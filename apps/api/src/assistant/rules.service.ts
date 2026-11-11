import { Injectable } from '@nestjs/common';
import { type AssistantOutcome, FORBIDDEN_RECOMMENDATION_TERMS, type Locale, OFFICIAL_CHANNELS, RULE_TOPICS, type RuleTopic } from '@ufe/shared';
import { assistantMay } from '../authz/permissions';
import { GuidanceService, GuidanceView } from '../guidance/guidance.service';
import { SpacesService } from '../spaces/spaces.service';
import { type Disclosure, disclosureOf } from './disclosure';
import { badCitations, ungroundedNumbers } from './grounding';
import { InteractionLog } from './interaction-log';
import { AssistantModel } from './model';

export interface RuleSource {
  ref: string;
  slug: string;
  title: string;
  institution: { name: string; url: string | null };
  sources: { title: string; url: string }[];
  reviewer: { name: string; role: string | null };
  verifiedOn: string;
}

export interface RuleAnswerView {
  disclosure: Disclosure;
  question: string;
  /** answered: it rests on a reviewed source. Anything else is a refusal, with where to ask instead. */
  outcome: AssistantOutcome;
  answer: { text: string; sources: RuleSource[] } | null;
  /** FR-313 / AC-32.2: the honest refusal — why, and the institution that does decide. */
  refusal: { reason: string; channels: { name: string; url: string }[] } | null;
  topic: RuleTopic;
  interactionId: string;
}

const SYSTEM = `You answer questions about Dominican rules and procedures (taxes, invoicing, social security, consumer complaints, credit records) for people using UFE, a personal and small-business finance app. You are an assistant, not an adviser, lawyer or accountant.

You are given reviewed guidance articles, each with a ref like [s1]. Rules:
- Answer only from those articles. Cite every article you use inline by its ref, like [s1].
- If the articles do not answer the question, refuse: set "refuse" to true and "answer" to an empty string. Refusing is the right answer when unsure; a confident guess is never acceptable.
- Do not write any number, date, rate, amount or deadline that is not written exactly in the articles.
- Never say what an authority, bank or court will decide, approve or reject. Never recommend; describe what the articles say.
- Always set "topic" to the subject the question is about, whether you answer or refuse.
- Write in the language you are asked for, in plain words, in two to six short sentences.

Return JSON: "refuse" (boolean), "answer" (string), "cited" (refs used), "topic" (one of the listed topics).`;

const SCHEMA = {
  type: 'object',
  properties: {
    refuse: { type: 'boolean' },
    answer: { type: 'string' },
    cited: { type: 'array', items: { type: 'string' } },
    topic: { type: 'string', enum: [...RULE_TOPICS] },
  },
  required: ['refuse', 'answer', 'cited', 'topic'],
  additionalProperties: false,
};

const LANGUAGE: Record<Locale, string> = { es: 'Spanish (Dominican Republic)', en: 'English', fr: 'French' };

/**
 * E32 / US-133 / FR-313, FR-319, AC-32.2, AC-32.5: a rule question answered only from reviewed guidance
 * — published, within its review date, with a named reviewer and its sources — and cited; otherwise
 * refused, with the official channel that does decide. There is no third way: an answer that does not
 * cite, cites what it was not given, carries a number its sources do not, or advises, is turned into
 * a refusal before anyone reads it.
 */
@Injectable()
export class RulesService {
  constructor(
    private readonly spaces: SpacesService,
    private readonly guidance: GuidanceService,
    private readonly model: AssistantModel,
    private readonly log: InteractionLog,
  ) {}

  async ask(userId: string, spaceId: string, input: { question: string; locale: Locale }): Promise<RuleAnswerView> {
    if (!assistantMay('space.read')) throw new Error('assistant principal cannot read');
    await this.spaces.requirePermission(userId, spaceId, 'space.read');
    const question = input.question.trim();
    // AC-15.2: stale guidance is not a source — nothing leans on it, the assistant included.
    const current = (await this.guidance.list()).filter((g) => !g.stale && g.reviewer && g.verifiedOn);
    const sources = current.map((g, i) => ({ ref: `s${i + 1}`, g }));
    const request = this.prompt(question, sources, input.locale);
    const base = { spaceId, userId, kind: 'ask' as const, subject: question.slice(0, 500), locale: input.locale, evidenceRefs: sources.map((s) => s.ref), request };

    const result = await this.model.complete({ system: SYSTEM, user: request, schema: SCHEMA });
    const refuse = async (outcome: AssistantOutcome, reason: string, topic: RuleTopic, model: string | null, extra: string[] = []): Promise<RuleAnswerView> => {
      const channels = this.channels(topic, extra);
      const interactionId = await this.log.record({ ...base, citedRefs: [], model, outcome, reason, output: result.kind === 'ok' ? JSON.stringify(result.json) : null });
      return { disclosure: disclosureOf(this.model), question, outcome, answer: null, refusal: { reason, channels }, topic, interactionId };
    };

    if (result.kind === 'unavailable') return refuse('unavailable', result.reason, 'other', this.model.name);
    if (result.kind === 'refused') return refuse('refused', 'declined', 'other', result.model);
    const r = result.json as { refuse?: unknown; answer?: unknown; cited?: unknown; topic?: unknown };
    const topic: RuleTopic = (RULE_TOPICS as readonly string[]).includes(String(r?.topic)) ? (r.topic as RuleTopic) : 'other';
    if (typeof r?.refuse !== 'boolean' || typeof r.answer !== 'string' || !Array.isArray(r.cited) || !r.cited.every((c) => typeof c === 'string')) return refuse('withheld', 'malformed', topic, result.model);
    // AC-32.2: no reviewed source at all — the only honest answer is a refusal, whatever came back.
    if (sources.length === 0) return refuse('refused', 'no_source', topic, result.model);
    if (r.refuse) return refuse('refused', 'not_in_sources', topic, result.model);

    const cited = [...new Set(r.cited as string[])];
    const bad = badCitations(cited, sources.map((s) => s.ref));
    if (bad) return refuse('withheld', bad.length ? 'unknown_citation' : 'uncited', topic, result.model);
    const used = sources.filter((s) => cited.includes(s.ref));
    const text = r.answer.trim();
    const unrefd = (s: string) => s.replace(/\[?s\d+\]?/g, ' ');
    if (ungroundedNumbers(unrefd(text), unrefd(this.prompt('', used, input.locale))).length) return refuse('withheld', 'ungrounded_number', topic, result.model, used.map((s) => s.g.institution.url ?? ''));
    if (FORBIDDEN_RECOMMENDATION_TERMS.some((re) => re.test(text))) return refuse('withheld', 'recommendation', topic, result.model);

    const interactionId = await this.log.record({ ...base, citedRefs: cited, model: result.model, outcome: 'answered', reason: null, output: JSON.stringify(result.json) });
    return {
      disclosure: disclosureOf(this.model),
      question,
      outcome: 'answered',
      answer: { text, sources: used.map((s) => this.source(s.ref, s.g)) },
      refusal: null,
      topic,
      interactionId,
    };
  }

  private prompt(question: string, sources: { ref: string; g: GuidanceView }[], locale: Locale): string {
    const articles = sources.map(({ ref, g }) =>
      [`[${ref}] ${g.title} — ${g.institution.name}`, g.summary, g.documents.length ? `Documents: ${g.documents.join('; ')}` : '', g.steps.length ? `Steps: ${g.steps.join(' / ')}` : '', `Limits: ${g.limitations}`].filter(Boolean).join('\n'),
    );
    return [`Language: ${LANGUAGE[locale]}`, `Topics: ${RULE_TOPICS.join(', ')}`, sources.length ? 'Reviewed guidance articles:' : 'Reviewed guidance articles: none.', ...articles, '', `Question: ${question}`].join('\n');
  }

  /** The official channel for the topic, and any institution a withheld answer leaned on. */
  private channels(topic: RuleTopic, extraUrls: string[]): { name: string; url: string }[] {
    const list = [...OFFICIAL_CHANNELS[topic]];
    for (const url of extraUrls) {
      const known = Object.values(OFFICIAL_CHANNELS).flat().find((c) => c.url === url);
      if (known && !list.some((c) => c.url === url)) list.push(known);
    }
    return list;
  }

  private source(ref: string, g: GuidanceView): RuleSource {
    return { ref, slug: g.slug, title: g.title, institution: g.institution, sources: g.sources, reviewer: { name: g.reviewer!.name, role: g.reviewer!.role }, verifiedOn: g.verifiedOn! };
  }
}
