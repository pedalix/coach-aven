import type { Config } from '../config.js';
import { asanaTracker } from './asana.js';
import type { Tracker } from './tracker.js';
import { youtrackTracker } from './youtrack.js';

// The trackers this installation has credentials for (.env). Which tickets are a project's own is the project's
// setting: `youtrackProjects`, `asanaProjects`.
export function trackersOf(cfg: Config): Tracker[] {
  return [...(cfg.youtrack ? [youtrackTracker(cfg, cfg.youtrack)] : []), ...(cfg.asana ? [asanaTracker(cfg.asana)] : [])];
}
