import * as T from 'three';
import type { Ball } from '../../shared/cricket';
import { release, duration, clamp, ease, shot, type Point } from './motion';

const white = 0xfaffff,
  navy = 0x0b2246,
  skin = 0xa3613d,
  ice = 0xd1edff;
const up = new T.Vector3(0, 1, 0),
  dir = new T.Vector3(),
  dummy = new T.Object3D(),
  color = new T.Color();

// Batch the articulated figures by shape, including the animated equipment.
function batch(scene: T.Scene, geometry: T.BufferGeometry, count: number, shadow = false) {
  const mesh = new T.InstancedMesh(
    geometry,
    shadow
      ? new T.MeshBasicMaterial({ transparent: true, opacity: 0.28, depthWrite: false })
      : new T.MeshLambertMaterial(),
    count,
  );
  mesh.frustumCulled = false;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  scene.add(mesh);
  return {
    start() {
      mesh.count = 0;
    },
    piece(a: Point, b: Point, r: number, hex: number, depth = r) {
      const len = dir.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).length();
      dummy.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
      dummy.scale.set(r, len, depth);
      dummy.quaternion.setFromUnitVectors(up, dir.normalize());
      dummy.updateMatrix();
      mesh.setMatrixAt(mesh.count, dummy.matrix);
      mesh.setColorAt(mesh.count++, color.setHex(hex));
    },
    finish() {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    },
  };
}
type Role = 'bowler' | 'striker' | 'partner' | 'keeper' | 'field';
export function players(scene: T.Scene) {
  const round = batch(scene, new T.SphereGeometry(1, 10, 7).scale(1, 0.5, 1), 400);
  const limb = batch(scene, new T.CylinderGeometry(0.94, 1, 1, 10), 240);
  const block = batch(scene, new T.BoxGeometry(2, 1, 2), 60);
  const shade = batch(scene, new T.CylinderGeometry(1, 1, 1, 16), 50, true);
  const batches = [round, limb, block, shade];
  const rod = limb.piece,
    oval = round.piece;
  return function pose(ball: Ball, t: number, path: ReturnType<typeof shot>) {
    batches.forEach((b) => b.start());
    const after = t - path.impact,
      hit = ease(after / 0.25);
    let hand: Point = [0, 0, 0];
    function man(role: Role, x: number, z: number, yaw: number, run = 0, pickup = 0) {
      const bat = role === 'striker' || role === 'partner',
        bowl = role === 'bowler',
        strike = role === 'striker';
      const blue = bat === (ball.innings === 1);
      const kit = blue ? 0x0867ef : 0xffc117,
        trim = blue ? 0xff7527 : 0x006444,
        cap = blue ? navy : 0x0c4736;
      const c = Math.cos(yaw),
        s = Math.sin(yaw);
      function p(u: number, v: number, w = 0): Point {
        return [x + u * c + w * s, v, z + w * c - u * s];
      }
      const step = t * 19,
        stride = Math.sin(step) * run;
      const bend =
        role === 'keeper'
          ? 0.38
          : role === 'field'
            ? 0.16 * (1 - run) + (path.caught ? 0 : pickup * 0.55)
            : strike
              ? 0.11
              : 0;
      const hip = 0.91 - bend * 0.67 + Math.abs(stride) * 0.08;
      const arm = clamp((t - release + 0.29) / 0.65);
      const lean = bowl ? 0.1 + 0.24 * ease((t - release) / 0.3) : bend * 0.85 + run * 0.14;
      const shoulder = hip + 0.54 - bend * 0.4;
      shade.piece(p(0.05, 0.021, 0.08), p(0.05, 0.024, 0.08), 0.36, 0x00172c, 0.47);
      shade.piece(p(0.24, 0.018, 0.32), p(0.24, 0.02, 0.32), 0.43, 0x102534, 0.74);
      for (const side of [-1, 1]) {
        const l = side * stride,
          foot = side * (0.19 + bend * 0.45);
        const lift = Math.max(0, -side * Math.cos(step)) * run * 0.4;
        const knee = p(foot, 0.5 - bend * 0.35 + lift * 0.66, 0.12 + bend * 0.48 + 0.27 * l);
        const boot = p(foot, 0.11 + lift, 0.48 * l + side * (strike ? 0.17 : 0) - lift * 0.32);
        rod(p(side * 0.11, hip, 0), knee, 0.103, kit);
        oval(
          p(foot, 0.405 - bend * 0.35 + lift * 0.66, 0.12 + bend * 0.48 + 0.27 * l),
          p(foot, 0.59 - bend * 0.35 + lift * 0.66, 0.12 + bend * 0.48 + 0.27 * l),
          0.095,
          kit,
        );
        rod(knee, boot, 0.082, kit);
        oval(
          p(foot, 0.024 + lift, 0.48 * l + side * (strike ? 0.17 : 0) - lift * 0.32 + 0.055),
          p(foot, 0.165 + lift, 0.48 * l + side * (strike ? 0.17 : 0) - lift * 0.32 + 0.055),
          0.106,
          white,
          0.176,
        );
        if (bat || role === 'keeper') {
          rod(
            p(foot, 0.15 + lift, side * (strike ? 0.17 : 0) + 0.065),
            p(foot, 0.55 - bend * 0.35, 0.19 + bend * 0.48),
            0.105,
            bat ? ice : trim,
          );
        }
      }
      oval(p(0, hip - 0.16), p(0, hip + 0.2), 0.21, kit, 0.159);
      rod(p(0, hip), p(0, shoulder, lean), 0.204, kit, 0.145);
      rod(p(0, hip + 0.05), p(0, hip + 0.095), 0.204, trim, 0.148);
      oval(p(0, shoulder - 0.18, lean), p(0, shoulder + 0.086, lean), 0.255, kit, 0.153);
      rod(p(0, shoulder, lean), p(0, shoulder + 0.13, lean + 0.03), 0.091, skin);
      const head = shoulder + 0.227;
      oval(p(0, head - 0.154, lean + 0.05), p(0, head + 0.16, lean + 0.05), 0.12, skin, 0.131);
      oval(p(0, head - 0.005, lean + 0.04), p(0, head + 0.19, lean + 0.04), 0.147, cap);
      oval(p(0, head + 0.024, lean + 0.17), p(0, head + 0.049, lean + 0.17), 0.146, cap, 0.12);
      if (bat)
        for (const y of [-0.084, -0.032])
          rod(p(-0.137, head + y, lean + 0.18), p(0.137, head + y, lean + 0.18), 0.009, navy);

      // The wrists and blade share a pivot. The blade sweeps through the ball at impact.
      const swing = strike ? ease((after + 0.22) / 0.44) : 0;
      const ready = strike ? ease((t - 0.4) / 0.54) : 0;
      const swingAngle = path.struck
        ? (swing - 0.5) * (ball.outcome === 0 ? 0.8 : 3.8) * ready
        : -0.7 * ready;
      const hx = (strike && path.struck ? path.line + 0.17 : 0.47) - 0.27 * hit,
        hy = hip + 0.08 + 0.2 * ready + 0.28 * hit,
        hz = 0.32 + 0.12 * ready;
      for (const side of [-1, 1]) {
        const joint = p(side * 0.212, shoulder - 0.016, lean);
        let elbow = p(side * 0.265, shoulder - 0.295, lean - side * stride * 0.24);
        let wrist = p(
          side * 0.23,
          shoulder - 0.533 + 0.2 * run,
          lean + 0.11 - side * stride * 0.38,
        );
        if (bat) {
          elbow = p(side * 0.29 + 0.12, shoulder - 0.21, lean + 0.2);
          wrist = p(hx + side * 0.04, hy + side * 0.05, hz);
        } else if (bowl && t > release - 0.29) {
          const a = arm * 2 * Math.PI - 2.8 + (side === 1 ? 0 : Math.PI);
          const reach = side === 1 ? 0.799 : 0.69;
          wrist = p(
            side * 0.265,
            shoulder + reach * Math.cos(a),
            lean + reach * Math.sin(a) + 0.18,
          );
          elbow = p(
            side * 0.298,
            shoulder + 0.52 * reach * Math.cos(a),
            lean + 0.52 * reach * Math.sin(a) + 0.09,
          );
        } else if (role === 'keeper') {
          wrist = p(side * (0.34 - 0.22 * hit), 0.59, lean + 0.56);
        }
        if (role === 'field' && path.caught && pickup > 0) {
          wrist = p(side * 0.065, 1 + pickup * 0.42, lean + 0.36);
          elbow = p(side * 0.2, shoulder - 0.16, lean + 0.2);
        }
        if (role === 'keeper' && path.method === 'Stumped' && after >= 0.15) {
          const [bx, by, bz] = path.at(t);
          wrist = [bx + side * 0.068, by, bz];
        }
        if (bowl && side === 1) hand = wrist;
        if (pickup > 0 && !path.caught) {
          wrist = p(side * 0.09, 0.98 - 0.86 * pickup, lean + 0.27);
          elbow = p(side * 0.19, shoulder - 0.36, lean + 0.12);
        }
        rod(joint, elbow, 0.077, kit);
        oval(
          p(side * 0.21, shoulder - 0.13, lean),
          p(side * 0.21, shoulder + 0.076, lean),
          0.097,
          trim,
        );
        rod(elbow, wrist, 0.054, skin);
        oval(
          [wrist[0], wrist[1] - 0.09, wrist[2]],
          [wrist[0], wrist[1] + 0.085, wrist[2]],
          bat || role === 'keeper' ? 0.093 : 0.066,
          bat || role === 'keeper' ? white : skin,
        );
      }
      if (bat) {
        const blade = (r: number) =>
          p(
            hx + r * Math.sin(swingAngle) * Math.sin(path.angle),
            hy - r * Math.cos(swingAngle),
            hz + r * Math.sin(swingAngle) * Math.cos(path.angle),
          );
        rod(blade(-0.13), blade(0.27), 0.032, trim);
        block.piece(blade(0.22), blade(0.933), 0.075, 0xffdea3, 0.045);
        block.piece(blade(0.32), blade(0.46), 0.077, navy, 0.046);
      }
    }
    man(
      'bowler',
      -0.35,
      8.81 + (release - t) * (t < release ? 6 : 1.35),
      Math.PI,
      1 - ease((t - release) / 0.45),
    );
    const advancing = path.method === 'Stumped' ? ease((t - path.impact + 0.35) / 0.35) : 0;
    man('striker', -0.17, -8.94 + 0.8 * advancing, 0);
    man('partner', 4.1, 9, -Math.PI + 0.25);
    if (path.method === 'Stumped') {
      const reach = ease((after - 0.15) / 0.34);
      man('keeper', path.line * (1 - reach), -11.68 + 0.76 * reach, 0);
    } else man('keeper', path.struck ? 0 : path.line * ease(after / 0.21), -13.83, 0);
    const end = path.at(duration);
    // Nine outfielders. The nearest one chases a running shot to its pickup.
    const chase = typeof ball.outcome === 'number' && ball.runs > 0 && ball.runs <= 3;
    for (let j = 0; j < 9; j++) {
      const a = path.angle + (2 * Math.PI * j) / 9;
      const r = j % 2 ? 26 : 43;
      const u = clamp(after / ((duration - path.impact) * 0.84));
      if (j === 0 && (chase || path.caught))
        man(
          'field',
          end[0] + (path.caught ? 0.5 : 0.86) + 6 * (1 - u),
          end[2],
          -Math.PI / 2,
          1 - ease((u - 0.8) * 5),
          ease((u - 0.66) * 3),
        );
      else
        man(
          'field',
          r * Math.sin(a) - Math.cos(a) * hit * 3,
          r * Math.cos(a) + Math.sin(a) * hit * 3,
          a + Math.PI,
          hit * 0.48,
        );
    }
    for (const z of [-10.06, 10.06]) {
      const falls = z < 0 ? ease((t - path.brokenAt) / 0.27) : 0;
      for (const dx of [-0.11, 0, 0.11])
        rod([dx, 0.02, z], [dx, 0.74, z], 0.023, falls ? 0xfc334c : 0x167ef4);
      for (const side of [-1, 1]) {
        const y = 0.756 + 1.7 * falls * (1 - falls) - 0.71 * falls;
        rod(
          [side * 0.45 * falls, y, z - falls * 0.44],
          [side * (0.11 + 0.45 * falls), y, z - falls * 0.5],
          0.019,
          white,
        );
      }
    }
    batches.forEach((b) => b.finish());
    return t < release ? hand : path.at(t);
  };
}
