// Shares the outside-UI AvatarView halo presentation (m83_presentation_catalog)
// with in-battle portraits such as the team roster bars. The battle store only
// carries the CTank buff halo; the roster avatar uses the same halo art as the
// menus. Presentation only: no protocol, item or gameplay data is involved.
import {nativeTankHalo} from './m83_tank_presentation.js';

let presentation = null;
export function registerHaloPresentation(catalog) { presentation = catalog?.halos ? catalog : null; }

/** Halo row for a roster character, or null. `tankLevel` is the tank level. */
export function rosterHalo({tankLevel, haloId} = {}) {
  if (!presentation) return null;
  return nativeTankHalo(presentation, {level: Number(tankLevel) || 1, haloId: Number(haloId) || 0});
}
