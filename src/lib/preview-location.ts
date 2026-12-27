import type { Point } from './drawing';

/** Document positions and drawing units survive changes in editor layout. */
export type PreviewLocation =
  /** `removePage`: the drawing ending at `position` was deleted, so remove its page command. */
  | { kind: 'text'; position: number; removePage?: string }
  | { kind: 'drawing'; point: Point }
  | { kind: 'inline-drawing'; from: number; point: Point };
