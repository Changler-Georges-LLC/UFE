import { Injectable } from '@nestjs/common';

/** Every time-dependent rule reads the time from here, so tests can move it. */
export abstract class Clock {
  abstract now(): Date;
}

@Injectable()
export class SystemClock extends Clock {
  now(): Date {
    return new Date();
  }
}
