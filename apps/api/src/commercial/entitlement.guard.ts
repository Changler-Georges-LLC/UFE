import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Capability } from '@ufe/shared';
import { EntitlementsService } from './entitlements.service';
import { CommercialEventsService } from './events.service';
import { AppError } from '../common/errors';
import { REQUIRES } from './requires';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * E14 / FR-153: the one place a plan is enforced. A write to a route marked @Requires is refused when
 * the space's plan does not include it; reads always pass (FR-154: the preview is the data itself).
 */
@Injectable()
export class EntitlementGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlements: EntitlementsService,
    private readonly events: CommercialEventsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const capability = this.reflector.getAllAndOverride<Capability | undefined>(REQUIRES, [ctx.getHandler(), ctx.getClass()]);
    if (!capability) return true;
    const req = ctx.switchToHttp().getRequest<{ method: string; params?: Record<string, string>; auth?: { user: { id: string } } }>();
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    const spaceId = req.params?.id;
    // A malformed id is the controller's to refuse, with its own error.
    if (!spaceId || !UUID.test(spaceId)) return true;
    try {
      await this.entitlements.require(spaceId, capability);
    } catch (err) {
      // US-080 / FR-159: the paywall moment — which capability a person reached for when the plan stopped them.
      if (err instanceof AppError) {
        const kind = (await this.entitlements.view(spaceId)).kind;
        await this.events.record(req.auth?.user.id, 'paywall_hit', { capability, spaceKind: kind });
      }
      throw err;
    }
    return true;
  }
}
