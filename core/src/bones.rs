//! Jointed puppets: a rig's traced drawing cut into paper pieces that are pinned together at joints and moved by
//! keyframed clips. A skeleton stands in for one part of a rig (its host, the single sheet the character was drawn
//! on); each bone is one piece, with a parent, a pivot and its own image. Everything else about the puppet, its 3D
//! sheet, the hit's spin, the turn round, stays as `rigs.rs` poses it, so the bones only add movement in the
//! paper's own plane.
//!
//! The host sends skeletons at start-up (`jr_rig_*` in `lib.rs`, from `assets/rigs/`), because which of a
//! character's presets plays is picked there, and the rig editor (`?rig`) sends every edit. A rig without a
//! skeleton is drawn as before. Skeletons are drawing only: nothing here reads or changes the simulation.
//!
//! Timing: idle, walk and hurt play in real time, a walk at its own length however fast the character steps when it
//! is one sheet (`step_rate`). The other clips are stretched over a phase of the character's action (`clip_for`).
//! Stop motion (`Skeleton::fps`) holds each pose for 1/fps of real time either way: a real-time clip shows its pose
//! at the last tick (`held`), and a stretched one shows as many poses as its phase has ticks (`slot`).

use crate::anim::*;
use crate::defs::ROLL_TIME;
use crate::rigs::Gait;

/// Most bones one skeleton can have.
pub const MAX_BONES: usize = 8;

// Clips, by the order the host numbers them (`CLIPS` in `src/rigs.js`).
pub const C_IDLE: usize = 0;
/// One loop is two steps, and takes the clip's own length.
pub const C_WALK: usize = 1;
/// Charging: a skill's startup, an enemy's wind-up. Stretched over the phase.
pub const C_WINDUP: usize = 2;
/// The active window, stretched over it.
pub const C_STRIKE: usize = 3;
/// The recovery, stretched over it.
pub const C_RECOVER: usize = 4;
/// Played from the moment of a hit, in seconds, then held on its last key.
pub const C_HURT: usize = 5;
/// A killed enemy's last second (`twist::DEATH_TIME`), stretched over it.
pub const C_DIE: usize = 6;
/// The roll's moving part, stretched over it.
pub const C_ROLL: usize = 7;
pub const N_CLIPS: usize = 8;

// How a key eases into the next one.
pub const EASE_LINEAR: u8 = 0;
/// Slow at both ends.
pub const EASE_SMOOTH: u8 = 1;
/// Holds this key's value until the next key.
pub const EASE_HOLD: u8 = 2;
/// Starts slow.
pub const EASE_IN: u8 = 3;
/// Ends slow.
pub const EASE_OUT: u8 = 4;
/// Overshoots the next key and settles back.
pub const EASE_BACK: u8 = 5;

/// A 2D affine map: `x' = a·x + c·y + tx`, `y' = b·x + d·y + ty`.
#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(C)]
pub struct Affine {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub tx: f32,
    pub ty: f32,
}

impl Affine {
    pub const ID: Affine = Affine {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        tx: 0.0,
        ty: 0.0,
    };

    pub fn apply(&self, x: f32, y: f32) -> (f32, f32) {
        (
            self.a * x + self.c * y + self.tx,
            self.b * x + self.d * y + self.ty,
        )
    }

    /// This map after `o`: `self(o(p))`.
    pub fn after(&self, o: &Affine) -> Affine {
        let (tx, ty) = self.apply(o.tx, o.ty);
        Affine {
            a: self.a * o.a + self.c * o.b,
            b: self.b * o.a + self.d * o.b,
            c: self.a * o.c + self.c * o.d,
            d: self.b * o.c + self.d * o.d,
            tx,
            ty,
        }
    }

    /// How a quad carried by this map is drawn: its rotation and how much its width and height are scaled. A
    /// shear, which a turned parent's squash gives its children, is dropped.
    pub fn quad(&self) -> (f32, f32, f32) {
        (
            self.b.atan2(self.a),
            (self.a * self.a + self.b * self.b).sqrt(),
            (self.c * self.c + self.d * self.d).sqrt(),
        )
    }
}

/// One paper piece, at rest. Lengths are in world units at drawn size 1, from the centre of the host part's quad,
/// for the puppet facing right.
#[derive(Clone, Copy, Debug)]
pub struct Bone {
    /// The bone it is pinned to, earlier in the list, or -1.
    pub parent: i32,
    /// The part id of its image.
    pub part: f32,
    pub cx: f32,
    pub cy: f32,
    pub hw: f32,
    pub hh: f32,
    /// The joint it turns about.
    pub px: f32,
    pub py: f32,
    /// Where it lies in the stack: lower is further back.
    pub order: f32,
    /// It shows the paper's edge. A piece cut from inside the drawing does not: the pieces under it show the
    /// puppet's edge along its outline.
    pub edge: bool,
}

/// A bone's local pose at one time: a turn about its pivot (radians, positive is clockwise on screen), a shift
/// and a scale.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Key {
    pub t: f32,
    pub rot: f32,
    pub x: f32,
    pub y: f32,
    pub sx: f32,
    pub sy: f32,
    pub ease: u8,
}

impl Key {
    pub const REST: Key = Key {
        t: 0.0,
        rot: 0.0,
        x: 0.0,
        y: 0.0,
        sx: 1.0,
        sy: 1.0,
        ease: EASE_LINEAR,
    };
}

/// One clip: each bone's keys in time order. A bone with no keys stays at rest.
#[derive(Clone, Debug, Default)]
pub struct Clip {
    /// Seconds. Clips stretched over a phase only use it as the scale of their keys' times.
    pub len: f32,
    pub looped: bool,
    pub tracks: [Vec<Key>; MAX_BONES],
}

#[derive(Clone, Debug, Default)]
pub struct Skeleton {
    /// The rig part the bones stand in for.
    pub host: f32,
    /// Poses per second of real time, for stop motion; 0 moves smoothly.
    pub fps: f32,
    /// How much of the rig's own whole-puppet poses (shift, tilt, squash, the walk's waddle) stays, 0..1.
    pub flat: f32,
    /// The pieces' seams are joined, so the puppet reads as one sheet: `draw_rig` draws every piece's paper edge
    /// under all of the pieces, and none shows along a cut. Otherwise each piece is a cutout with its own edge.
    pub joined: bool,
    pub bones: Vec<Bone>,
    pub clips: [Clip; N_CLIPS],
}

/// Every bone's map from its rest place to where the clip puts it.
pub type BonePose = [Affine; MAX_BONES];

fn ease(kind: u8, u: f32) -> f32 {
    match kind {
        EASE_SMOOTH => u * u * (3.0 - 2.0 * u),
        EASE_HOLD => 0.0,
        EASE_IN => u * u,
        EASE_OUT => 1.0 - (1.0 - u) * (1.0 - u),
        EASE_BACK => {
            // The usual "back out" curve: past the target by about a tenth, then back.
            let (c1, v) = (1.70158, u - 1.0);
            1.0 + (c1 + 1.0) * v * v * v + c1 * v * v
        }
        _ => u,
    }
}

fn mix(a: &Key, b: &Key, u: f32) -> Key {
    let k = ease(a.ease, u.clamp(0.0, 1.0));
    let l = |p: f32, q: f32| p + (q - p) * k;
    Key {
        t: l(a.t, b.t),
        rot: l(a.rot, b.rot),
        x: l(a.x, b.x),
        y: l(a.y, b.y),
        sx: l(a.sx, b.sx),
        sy: l(a.sy, b.sy),
        ease: a.ease,
    }
}

impl Clip {
    /// A time within the clip: wrapped round a loop, held at the ends of any other.
    fn within(&self, t: f32) -> f32 {
        if self.looped && self.len > 0.0 {
            t.rem_euclid(self.len)
        } else {
            t.clamp(0.0, self.len.max(0.0))
        }
    }

    /// A bone's local pose at time `t` (seconds into the clip).
    pub fn sample(&self, bone: usize, t: f32) -> Key {
        let keys = match self.tracks.get(bone) {
            Some(k) if !k.is_empty() => k,
            _ => return Key::REST,
        };
        let (first, last) = (&keys[0], &keys[keys.len() - 1]);
        if t <= first.t {
            // A looped clip eases from its last key round to its first.
            if self.looped && first.t > 0.0 && keys.len() > 1 {
                let span = self.len - last.t + first.t;
                if span > 0.0 {
                    return mix(last, first, (t + self.len - last.t) / span);
                }
            }
            return *first;
        }
        if t >= last.t {
            if self.looped && keys.len() > 1 {
                let span = self.len - last.t + first.t;
                if span > 0.0 {
                    return mix(last, first, (t - last.t) / span);
                }
            }
            return *last;
        }
        let i = keys.iter().position(|k| k.t > t).unwrap_or(keys.len() - 1);
        let (a, b) = (&keys[i - 1], &keys[i]);
        let span = b.t - a.t;
        if span <= 0.0 {
            *b
        } else {
            mix(a, b, (t - a.t) / span)
        }
    }
}

impl Skeleton {
    /// Where clip `clip`, playing in real time, puts every bone at time `t`: with stop motion, where it was at the
    /// last tick.
    pub fn pose(&self, clip: usize, t: f32) -> BonePose {
        self.place(clip, self.held(clip, t))
    }

    /// The time a clip that plays in real time shows at time `t`. Stop motion holds each pose until the next one is
    /// due: the clip at the last tick, `t` rounded down to 1/fps.
    pub fn held(&self, clip: usize, t: f32) -> f32 {
        match self.clips.get(clip) {
            Some(c) if self.fps > 0.0 => (c.within(t) * self.fps + 1e-4).floor() / self.fps,
            _ => t,
        }
    }

    /// The time a clip stretched over a phase shows, `k` (0..1) through a phase that really lasts `dur` seconds.
    /// Stop motion divides the phase into as many slots of 1/fps as it lasts, at least one, and each slot shows the
    /// clip at the slot's end. So the clip's last pose is always seen, even in a phase shorter than one tick.
    pub fn slot(&self, clip: usize, k: f32, dur: f32) -> f32 {
        let (k, len) = (k.clamp(0.0, 1.0), self.clips[clip].len);
        if self.fps <= 0.0 {
            return k * len;
        }
        // A record with no length (a pose held outside the game): as if the clip played in real time.
        let dur = if dur > 0.0 { dur } else { len };
        let n = (dur * self.fps).round().max(1.0);
        let i = (k * n).floor().min(n - 1.0);
        // A hair late, so a key set exactly at the slot's end has been reached despite rounding.
        (len * ((i + 1.0) / n) + 1e-4).min(len)
    }

    /// Walk steps per second: one loop of the walk clip is two steps. `None` without a walk clip.
    pub fn step_rate(&self) -> Option<f32> {
        let len = self.clips[C_WALK].len;
        (len > 0.0).then(|| 2.0 / len)
    }

    /// The walk steps that go with the pose stop motion is holding, for the whole sheet's bob, sway and tilt to
    /// change on the same ticks as the pieces. They come round every four steps (`rigs::pose`), so only that much
    /// is kept.
    pub fn held_steps(&self, steps: f32) -> f32 {
        let len = self.clips[C_WALK].len;
        if self.fps <= 0.0 || len <= 0.0 {
            return steps;
        }
        let round = (steps * 0.5).floor().rem_euclid(2.0);
        // A hair late, so a tick on a whole step counts as that step despite rounding.
        2.0 * (round + self.held(C_WALK, self.walk_time(steps)) / len) + 1e-3
    }

    fn walk_time(&self, steps: f32) -> f32 {
        (steps * 0.5).rem_euclid(1.0) * self.clips[C_WALK].len
    }

    /// Where clip `clip` puts every bone at exactly time `t`. Parents come before their children, so one pass does
    /// it.
    pub fn place(&self, clip: usize, t: f32) -> BonePose {
        let mut out = [Affine::ID; MAX_BONES];
        let Some(c) = self.clips.get(clip) else {
            return out;
        };
        let t = c.within(t);
        for (i, b) in self.bones.iter().enumerate().take(MAX_BONES) {
            let k = c.sample(i, t);
            let (cs, sn) = (k.rot.cos(), k.rot.sin());
            // Scale, then turn, about the pivot, then shift.
            let (a, bb, cc, d) = (cs * k.sx, sn * k.sx, -sn * k.sy, cs * k.sy);
            let local = Affine {
                a,
                b: bb,
                c: cc,
                d,
                tx: b.px + k.x - (a * b.px + cc * b.py),
                ty: b.py + k.y - (bb * b.px + d * b.py),
            };
            out[i] = match usize::try_from(b.parent) {
                Ok(p) if p < i => out[p].after(&local),
                _ => local,
            };
        }
        out
    }

    /// The clip a character's animation record calls for, and the time in it to show (for `place`: stop motion is
    /// already in it). A hit shows over standing and walking for as long as the hurt clip lasts, since a light hit
    /// does not stop a character.
    pub fn clip_for(&self, a: &Anim, g: Gait) -> (usize, f32) {
        let stretched = |c: usize, k: f32, dur: f32| (c, self.slot(c, k, dur));
        let real = |c: usize, t: f32| (c, self.held(c, t));
        let hurt = &self.clips[C_HURT];
        let flinch = a.hit_age >= 0.0 && a.hit_age < hurt.len;
        match a.phase {
            A_DYING => stretched(C_DIE, a.k, a.len),
            A_STARTUP => stretched(C_WINDUP, a.k, a.len),
            A_ACTIVE => stretched(C_STRIKE, a.k, a.len),
            A_RECOVERY => stretched(C_RECOVER, a.k, a.len),
            A_ROLL => stretched(C_ROLL, a.k * a.len / ROLL_TIME, ROLL_TIME),
            A_HURT | A_DOWN | A_STUNNED | A_GRABBED => real(C_HURT, a.hit_age.clamp(0.0, hurt.len)),
            _ if flinch => real(C_HURT, a.hit_age),
            // One walk cycle is two steps.
            A_WALK => real(C_WALK, self.walk_time(g.steps)),
            _ => real(C_IDLE, g.clock),
        }
    }

    /// A bone's rest place and size after its map: the quad's centre, half size and rotation.
    pub fn placed(&self, bone: usize, m: &Affine) -> (f32, f32, f32, f32, f32) {
        let b = &self.bones[bone];
        let (x, y) = m.apply(b.cx, b.cy);
        let (rot, sx, sy) = m.quad();
        (x, y, b.hw * sx, b.hh * sy, rot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use core::f32::consts::FRAC_PI_2;

    fn bone(parent: i32, cx: f32, cy: f32, px: f32, py: f32) -> Bone {
        Bone {
            parent,
            part: 64.0,
            cx,
            cy,
            hw: 10.0,
            hh: 10.0,
            px,
            py,
            order: 0.0,
            edge: true,
        }
    }

    fn key(t: f32, rot: f32) -> Key {
        Key {
            t,
            rot,
            ..Key::REST
        }
    }

    /// A body with a head pinned on top of it, and a hat pinned on the head.
    fn doll() -> Skeleton {
        let mut s = Skeleton {
            bones: vec![
                bone(-1, 0.0, 0.0, 0.0, 10.0),
                bone(0, 0.0, -20.0, 0.0, -10.0),
                bone(1, 0.0, -35.0, 0.0, -30.0),
            ],
            ..Skeleton::default()
        };
        s.clips[C_IDLE].len = 1.0;
        s.clips[C_IDLE].looped = true;
        s
    }

    fn near(a: (f32, f32), b: (f32, f32)) -> bool {
        (a.0 - b.0).abs() < 1e-3 && (a.1 - b.1).abs() < 1e-3
    }

    #[test]
    fn a_clip_with_no_keys_leaves_every_bone_at_rest() {
        let s = doll();
        assert_eq!(s.pose(C_IDLE, 0.4), [Affine::ID; MAX_BONES]);
        assert_eq!(s.pose(C_WALK, 0.4), [Affine::ID; MAX_BONES]);
        // A clip the host never sent, too.
        assert_eq!(s.pose(99, 0.0), [Affine::ID; MAX_BONES]);
    }

    #[test]
    fn a_bone_turns_about_its_pivot_and_carries_its_children() {
        let mut s = doll();
        // The head turns a quarter turn clockwise about its joint at the neck.
        s.clips[C_IDLE].tracks[1] = vec![key(0.0, FRAC_PI_2)];
        let m = s.pose(C_IDLE, 0.0);
        assert_eq!(m[0], Affine::ID);
        // The pivot stays; the head's centre, 10 above it, swings round to 10 to its right.
        assert!(near(m[1].apply(0.0, -10.0), (0.0, -10.0)));
        assert!(near(m[1].apply(0.0, -20.0), (10.0, -10.0)));
        // The hat, pinned to the head, goes with it.
        assert!(near(m[2].apply(0.0, -35.0), (25.0, -10.0)));
        let (x, y, hw, hh, rot) = s.placed(2, &m[2]);
        assert!(near((x, y), (25.0, -10.0)) && near((hw, hh), (10.0, 10.0)));
        assert!((rot - FRAC_PI_2).abs() < 1e-4);
        // The hat's own turn adds to the head's.
        s.clips[C_IDLE].tracks[2] = vec![key(0.0, FRAC_PI_2)];
        let m = s.pose(C_IDLE, 0.0);
        assert!((m[2].quad().0.abs() - core::f32::consts::PI).abs() < 1e-4);
    }

    #[test]
    fn shift_and_scale_are_about_the_pivot() {
        let mut s = doll();
        s.clips[C_IDLE].tracks[0] = vec![Key {
            x: 3.0,
            y: -2.0,
            sx: 2.0,
            sy: 0.5,
            ..Key::REST
        }];
        let m = s.pose(C_IDLE, 0.0);
        // The pivot moves by the shift alone; a point 10 above it ends 5 above, squashed.
        assert!(near(m[0].apply(0.0, 10.0), (3.0, 8.0)));
        assert!(near(m[0].apply(4.0, 0.0), (11.0, 3.0)));
        let (.., hw, hh, _) = s.placed(0, &m[0]);
        assert!(near((hw, hh), (20.0, 5.0)));
    }

    #[test]
    fn keys_ease_and_hold() {
        let mut s = doll();
        let at = |s: &Skeleton, t: f32| s.clips[C_IDLE].sample(0, t).rot;
        s.clips[C_IDLE].tracks[0] = vec![key(0.2, 0.0), key(0.6, 1.0)];
        s.clips[C_IDLE].looped = false;
        // Before the first key and after the last, it holds them.
        assert_eq!((at(&s, 0.0), at(&s, 0.9)), (0.0, 1.0));
        assert!((at(&s, 0.4) - 0.5).abs() < 1e-5);
        s.clips[C_IDLE].tracks[0][0].ease = EASE_HOLD;
        assert_eq!(at(&s, 0.59), 0.0);
        s.clips[C_IDLE].tracks[0][0].ease = EASE_IN;
        assert!(at(&s, 0.4) < 0.5);
        s.clips[C_IDLE].tracks[0][0].ease = EASE_OUT;
        assert!(at(&s, 0.4) > 0.5);
        s.clips[C_IDLE].tracks[0][0].ease = EASE_BACK;
        assert!(at(&s, 0.5) > 1.0 && (at(&s, 0.6) - 1.0).abs() < 1e-5);
        for kind in [EASE_LINEAR, EASE_SMOOTH, EASE_IN, EASE_OUT, EASE_BACK] {
            assert!(ease(kind, 0.0).abs() < 1e-5 && (ease(kind, 1.0) - 1.0).abs() < 1e-5);
        }
    }

    #[test]
    fn a_looped_clip_eases_from_its_last_key_round_to_its_first() {
        let mut s = doll();
        s.clips[C_IDLE].tracks[0] = vec![key(0.25, 0.0), key(0.75, 1.0)];
        let rot = |t: f32| s.pose(C_IDLE, t)[0].quad().0;
        // Half way between the last key (0.75) and the first again (1.25) is the clip's end.
        assert!((rot(0.0) - 0.5).abs() < 1e-4 && (rot(1.0) - 0.5).abs() < 1e-4);
        assert!((rot(0.125) - 0.25).abs() < 1e-4 && (rot(0.875) - 0.75).abs() < 1e-4);
        // And the time wraps.
        assert!((rot(2.5) - rot(0.5)).abs() < 1e-5 && (rot(-0.5) - rot(0.5)).abs() < 1e-5);
    }

    #[test]
    fn stop_motion_holds_each_pose() {
        let mut s = doll();
        s.clips[C_IDLE].tracks[0] = vec![key(0.0, 0.0), key(1.0, 1.0)];
        s.clips[C_IDLE].looped = false;
        s.fps = 4.0;
        let rot = |t: f32| s.pose(C_IDLE, t)[0].quad().0;
        assert_eq!(rot(0.26), rot(0.49));
        assert!((rot(0.26) - 0.25).abs() < 1e-4 && (rot(0.51) - 0.5).abs() < 1e-4);
    }

    fn rec(phase: f32, k: f32, len: f32) -> Anim {
        Anim {
            who: 0.0,
            id: 0.0,
            x: 0.0,
            y: 0.0,
            face: 1.0,
            phase,
            k,
            len,
            cancel: -1.0,
            dx: 1.0,
            dy: 0.0,
            step: 0.0,
            hit_dx: 0.0,
            hit_dy: 0.0,
            hit_dmg: 0.0,
            hit_age: 1e6,
            twist: 0.0,
        }
    }

    #[test]
    fn each_phase_plays_its_clip() {
        let mut s = doll();
        for (c, len) in [0.8, 0.6, 0.5, 0.2, 0.4, 0.3, 1.0, 0.3]
            .into_iter()
            .enumerate()
        {
            s.clips[c].len = len;
        }
        let g = Gait {
            clock: 3.25,
            steps: 3.0,
            ..Gait::default()
        };
        assert_eq!(s.clip_for(&rec(A_IDLE, 0.0, 0.0), g), (C_IDLE, 3.25));
        // Three steps in is half way through the second cycle.
        let (c, t) = s.clip_for(&rec(A_WALK, 0.0, 0.0), g);
        assert!(c == C_WALK && (t - 0.3).abs() < 1e-5);
        // Phases with a length stretch their clip over it.
        assert_eq!(s.clip_for(&rec(A_STARTUP, 0.5, 2.0), g), (C_WINDUP, 0.25));
        assert_eq!(s.clip_for(&rec(A_ACTIVE, 1.0, 0.1), g), (C_STRIKE, 0.2));
        assert_eq!(s.clip_for(&rec(A_RECOVERY, 0.25, 0.3), g), (C_RECOVER, 0.1));
        assert_eq!(s.clip_for(&rec(A_DYING, 0.5, 1.0), g), (C_DIE, 0.5));
        // The roll's clip ends when it stops moving, before its recovery is over.
        let (c, t) = s.clip_for(&rec(A_ROLL, 0.9, ROLL_TIME * 2.0), g);
        assert!(c == C_ROLL && (t - 0.3).abs() < 1e-5);
        // A hit plays from the moment it landed, over standing and walking but not over an attack.
        let hit = |phase| Anim {
            hit_age: 0.1,
            ..rec(phase, 0.5, 1.0)
        };
        assert_eq!(s.clip_for(&hit(A_WALK), g), (C_HURT, 0.1));
        assert_eq!(s.clip_for(&hit(A_IDLE), g), (C_HURT, 0.1));
        assert_eq!(s.clip_for(&hit(A_STARTUP), g).0, C_WINDUP);
        // Stopped by a hit, it holds the clip's last key.
        let held = Anim {
            hit_age: 5.0,
            ..rec(A_HURT, 0.0, 0.0)
        };
        assert_eq!(s.clip_for(&held, g), (C_HURT, 0.3));
    }

    /// The times a stop-motion skeleton shows of a clip over a phase, each once, stepping in 60ths of a second.
    fn shown(s: &Skeleton, phase: f32, dur: f32) -> Vec<f32> {
        let mut out = vec![];
        let frames = (dur * 60.0).round() as i32;
        for f in 0..=frames {
            let (_, t) = s.clip_for(&rec(phase, f as f32 / frames as f32, dur), Gait::default());
            if out.last() != Some(&t) {
                out.push(t);
            }
        }
        out
    }

    #[test]
    fn stop_motion_divides_a_stretched_action_into_real_ticks() {
        let mut s = doll();
        s.fps = 8.0;
        s.clips[C_WINDUP].len = 0.6;
        s.clips[C_STRIKE].len = 0.3;
        s.clips[C_ROLL].len = 0.4;
        let near = |a: &[f32], b: &[f32]| {
            assert_eq!(a.len(), b.len(), "{a:?}");
            assert!(a.iter().zip(b).all(|(x, y)| (x - y).abs() < 2e-4), "{a:?}");
        };
        // A strike of 0.18 s has room for one pose at 8 a second: the clip's last.
        assert_eq!(shown(&s, A_ACTIVE, 0.18), [0.3]);
        // Shorter than a tick, too.
        assert_eq!(shown(&s, A_ACTIVE, 0.05), [0.3]);
        // A wind-up of 0.55 s shows four, each the end of its quarter of the clip.
        near(&shown(&s, A_STARTUP, 0.55), &[0.15, 0.3, 0.45, 0.6]);
        // The roll's poses share the time it moves, not its recovery.
        near(&shown(&s, A_ROLL, ROLL_TIME * 2.0), &[0.2, 0.4]);
        // With no length, the clip's own.
        near(&[s.slot(C_STRIKE, 0.0, 0.0)], &[0.15]);
        assert_eq!(s.slot(C_STRIKE, 1.0, 0.0), 0.3);
        // A key held until the last pose shows in it.
        s.clips[C_STRIKE].tracks[0] = vec![
            Key {
                ease: EASE_HOLD,
                ..key(0.0, 0.0)
            },
            key(0.3, 1.0),
        ];
        let (c, t) = s.clip_for(&rec(A_ACTIVE, 0.1, 0.18), Gait::default());
        assert!((s.place(c, t)[0].quad().0 - 1.0).abs() < 1e-5);
        // Without stop motion it is stretched evenly.
        s.fps = 0.0;
        assert_eq!(
            s.clip_for(&rec(A_ACTIVE, 0.5, 0.18), Gait::default()),
            (C_STRIKE, 0.15)
        );
    }

    #[test]
    fn a_walk_plays_at_its_own_length() {
        let mut s = doll();
        assert_eq!(s.step_rate(), None);
        s.clips[C_WALK].len = 0.6;
        s.clips[C_WALK].looped = true;
        let at = |s: &Skeleton, secs: f32| {
            let steps = secs * s.step_rate().unwrap();
            let g = Gait {
                steps,
                ..Gait::default()
            };
            (s.clip_for(&rec(A_WALK, 0.0, 0.0), g).1, s.held_steps(steps))
        };
        // Real time in is clip time out, round and round, and one loop is two steps.
        assert!((at(&s, 0.25).0 - 0.25).abs() < 1e-4 && (at(&s, 1.45).0 - 0.25).abs() < 1e-4);
        assert!((at(&s, 0.6).1 - 2.0).abs() < 1e-4);
        // Stop motion holds it for whole ticks, and the steps the whole sheet moves by hold with it.
        s.fps = 8.0;
        s.clips[C_WALK].len = 0.5;
        let (t, steps) = at(&s, 0.26);
        assert_eq!((t, steps), at(&s, 0.37));
        assert!((t - 0.25).abs() < 1e-5 && (steps - 1.0).abs() < 2e-3);
        // Half way round is the off step, not the one before it.
        assert_eq!(steps.floor(), 1.0);
        let next = at(&s, 0.38);
        assert!((next.0 - 0.375).abs() < 1e-5 && (next.1 - 1.5).abs() < 2e-3);
        // The second loop's steps go on from the first's, and four steps on it all comes round again.
        assert!((at(&s, 0.76).1 - 3.0).abs() < 2e-3);
        assert!((at(&s, 1.26).1 - steps).abs() < 1e-5);
    }
}
