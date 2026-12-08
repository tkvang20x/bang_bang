// Supply plane: presentation only. The server announces an air-drop crate
// with S1556 whose shield field holds the milliseconds until it lands
// (map_objects.AIR_DROP_LEAD_MS); pickup is refused server-side until then.
// The plane flies right-to-left over the drop point, releases the crate, and
// the crate falls under a parachute; the real scene item takes over on landing.

const PLANE_URL = '/rez/zh_CN/effect/plane/81d29b5441caa6849b2c15c2d4758362.png';
const FRAME_W = 320, FRAME_H = 240, FRAME_MS = 70;
const FALL_MS = 1100, SPEED = .75, TAIL_MS = 4500, ALTITUDE = 150, PLANE_SCALE = .85;

export function airDropLandAt(object) {
  if (!object || (object.objectId >>> 26) !== 4 || !(object.shield > 0)) return null;
  return (object.lastSnapshotAt ?? 0) + object.shield;
}

/** True while the crate is still in the air (the item itself is not drawn). */
export function airDropFalling(object, now) {
  const landAt = airDropLandAt(object);
  return landAt !== null && now < landAt;
}

function parachuteCanvas() {
  const canvas = document.createElement('canvas'); canvas.width = 72; canvas.height = 96;
  const c = canvas.getContext('2d');
  // Canopy.
  const g = c.createLinearGradient(0, 0, 72, 0);
  g.addColorStop(0, '#d9452b'); g.addColorStop(.5, '#f7f1e3'); g.addColorStop(1, '#d9452b');
  c.fillStyle = g; c.beginPath(); c.moveTo(4, 34); c.quadraticCurveTo(36, -14, 68, 34);
  for (let i = 3; i >= 0; i--) c.quadraticCurveTo(8 + i * 16 + 8, 26, 4 + i * 16, 34);
  c.closePath(); c.fill(); c.strokeStyle = 'rgba(60,20,10,.6)'; c.lineWidth = 1.5; c.stroke();
  // Cords.
  c.strokeStyle = 'rgba(40,30,20,.8)'; c.lineWidth = 1;
  for (const x of [6, 24, 48, 66]) { c.beginPath(); c.moveTo(x, 33); c.lineTo(36, 64); c.stroke(); }
  // Crate.
  c.fillStyle = '#9a6a32'; c.fillRect(20, 62, 32, 30);
  c.strokeStyle = '#4e3214'; c.lineWidth = 2; c.strokeRect(20, 62, 32, 30);
  c.beginPath(); c.moveTo(20, 62); c.lineTo(52, 92); c.moveTo(52, 62); c.lineTo(20, 92); c.stroke();
  c.fillStyle = '#e8c547'; c.fillRect(31, 73, 10, 8);
  return canvas;
}

function shadowCanvas() {
  // Round soft blob; drawn with a wide aspect ratio to get an ellipse.
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
  const c = canvas.getContext('2d'), g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(0,0,0,.5)'); g.addColorStop(.6, 'rgba(0,0,0,.25)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  c.fillStyle = g; c.fillRect(0, 0, 64, 64); return canvas;
}

export class AirDropView {
  constructor() { this.flights = new Map(); this.image = null; this.parachute = null; this.shadow = null; }

  reset() { this.flights.clear(); }

  ensureAssets() {
    if (this.image || typeof Image !== 'function') return;
    this.image = new Image(); this.image.decoding = 'async'; this.image.src = PLANE_URL;
    this.parachute = parachuteCanvas(); this.shadow = shadowCanvas();
  }

  /** Register newly announced crates; returns true when a new plane starts. */
  consume(state, now) {
    let started = false;
    for (const object of Object.values(state.objects)) {
      if (object.removed) continue;
      const landAt = airDropLandAt(object);
      if (landAt === null) continue;
      const key = `${object.objectId}:${object.lifeEpoch}`;
      if (this.flights.has(key)) continue;
      if (landAt + TAIL_MS < now) continue;
      this.ensureAssets();
      this.flights.set(key, {x: object.x, y: object.y, landAt, releaseAt: landAt - FALL_MS});
      started = true;
    }
    for (const [key, flight] of this.flights) if (now > flight.landAt + TAIL_MS) this.flights.delete(key);
    return started;
  }

  draw(view, now) {
    if (!this.flights.size) return;
    const zoom = view.camera.zoom;
    for (const flight of this.flights.values()) {
      if (this.image?.complete && this.image.naturalWidth) this.drawPlane(view, flight, now, zoom);
      // Falling crate (and its ground shadow) between release and landing.
      if (now >= flight.releaseAt && now < flight.landAt) {
        const p = (now - flight.releaseAt) / FALL_MS, ground = view.screenPoint(flight.x, flight.y);
        const shadowScale = .5 + .5 * p;
        view.surface.draw(this.shadow, {sw: 64, sh: 64, x: ground.x, y: ground.y,
          width: 64 * shadowScale * zoom, height: 24 * shadowScale * zoom, alpha: .4 + .6 * p});
        const lift = ALTITUDE * (1 - p) * zoom, sway = Math.sin(now / 160) * .12 * (1 - p);
        view.surface.draw(this.parachute, {sw: 72, sh: 96, x: ground.x, y: ground.y - 30 * zoom - lift,
          width: 72 * zoom, height: 96 * zoom, rotation: sway});
      }
    }
  }

  drawPlane(view, flight, now, zoom) {
    // Plane: x(t) = drop.x + SPEED * (releaseAt - t); flies right-to-left.
    const x = flight.x + SPEED * (flight.releaseAt - now), y = flight.y - ALTITUDE;
    const screen = view.screenPoint(x, y), w = FRAME_W * PLANE_SCALE * zoom, h = FRAME_H * PLANE_SCALE * zoom;
    if (screen.x < -w || screen.x > view.width + w || screen.y < -h || screen.y > view.height + h) return;
    const shadowAt = view.screenPoint(x, flight.y);
    view.surface.draw(this.shadow, {sw: 64, sh: 64, x: shadowAt.x, y: shadowAt.y,
      width: 200 * zoom, height: 60 * zoom, alpha: .55});
    const frame = Math.floor(now / FRAME_MS) % 2;
    view.surface.draw(this.image, {sx: frame * FRAME_W, sy: 0, sw: FRAME_W, sh: FRAME_H,
      x: screen.x, y: screen.y, width: w, height: h});
  }
}
