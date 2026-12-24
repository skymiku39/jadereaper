//! Puppet rigs: a character is a few rigid paper parts placed around its ground point, and it is animated by
//! posing the whole puppet (shift, tilt, squash) rather than by sprite frames. Each rig has its own wind-up, attack,
//! hurt and roll poses; walking flips between two tilts. The rigs are in `content/game.json`.
//!
//! Each part is also a sheet of paper in 3D: a whole puppet can turn, lean, lift and bend (`Sheet`), and its parts
//! are then drawn back to front by their depth after the turn, not by a depth buffer.

use crate::anim::*;
use crate::bones::{Bone, BonePose, MAX_BONES};
use crate::defs::{
    orient, Sheet, EDGE_ONLY, NO_MARGIN, NO_SHADOW, NO_SHADOW_NO_EDGE, PAPER_ONLY, PITCH, RANK,
    RANK_ZERO, ROLL_TIME, SHADOW_MASK, SHADOW_ONLY, SHADOW_SOFT, SHEET_MASK, SHEET_PAD,
};
use crate::game::Game;

/// One paper part of a rig, placed relative to the ground point with the character facing right.
#[derive(Clone, Copy, Debug)]
pub struct RigPart {
    pub part: f32,
    pub x: f32,
    pub y: f32,
    pub hw: f32,
    pub hh: f32,
    pub rot: f32,
    pub color: [f32; 3],
    /// Held in the hand (the scythe): it swings with an attack instead of following the pose.
    pub held: bool,
}

/// A whole-puppet pose: a shift, a tilt about the ground point, and a squash.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub dx: f32,
    pub dy: f32,
    pub tilt: f32,
    pub sx: f32,
    pub sy: f32,
}

impl Pose {
    pub const REST: Pose = Pose {
        dx: 0.0,
        dy: 0.0,
        tilt: 0.0,
        sx: 1.0,
        sy: 1.0,
    };

    /// Blend from this pose to another by `k` in 0..1.
    pub fn mix(&self, o: &Pose, k: f32) -> Pose {
        let l = |a: f32, b: f32| a + (b - a) * k;
        Pose {
            dx: l(self.dx, o.dx),
            dy: l(self.dy, o.dy),
            tilt: l(self.tilt, o.tilt),
            sx: l(self.sx, o.sx),
            sy: l(self.sy, o.sy),
        }
    }
}

/// A rig's 3D pose numbers (`sheet` in `content/game.json`): how its sheet turns, leans, lifts and bends in each
/// animation phase. Angles are in radians, lifts in world units, and turns are for the puppet facing right. All
/// zero (the bosses, for now) keeps the puppet flat.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SheetPose {
    /// Charging and striking: the most it turns towards the skill's direction on the ground.
    pub aim: f32,
    /// Charging: how far it leans back at full charge.
    pub charge: f32,
    /// Charging: how hard it trembles over the last fifth.
    pub tremble: f32,
    /// Striking: the lean it snaps to (negative is forward, towards the camera).
    pub strike: f32,
    /// Recovery: the lean and bend it sags to before the cancel point.
    pub sag: f32,
    pub sag_bend: f32,
    /// Recovery: how high it hops as it pops upright at the cancel point.
    pub pop: f32,
    /// Grabbed: how far it is pinned back, and how hard it shakes.
    pub grab: f32,
    pub shake: f32,
    /// Roll: whole spins in its own plane, about its middle.
    pub roll: f32,
    /// Walking: how high it bobs each step, and how far it sways (turns) each way.
    pub bob: f32,
    pub sway: f32,
    /// How much of every lean bends the paper instead of tipping it, 0..1: at 1 the puppet bows from its planted
    /// feet with its top reaching the same height as the rigid lean would (lying down and being pinned stay rigid).
    pub flex: f32,
    /// Walking: how far it bows back and forth with each step, in radians at its top.
    pub walk_curl: f32,
}

impl SheetPose {
    /// A number by its name in `SHEET_KEYS`, for the ?debug setter.
    pub fn field_mut(&mut self, name: &str) -> Option<&mut f32> {
        Some(match name {
            "aim" => &mut self.aim,
            "charge" => &mut self.charge,
            "tremble" => &mut self.tremble,
            "strike" => &mut self.strike,
            "sag" => &mut self.sag,
            "sag_bend" => &mut self.sag_bend,
            "pop" => &mut self.pop,
            "grab" => &mut self.grab,
            "shake" => &mut self.shake,
            "roll" => &mut self.roll,
            "bob" => &mut self.bob,
            "sway" => &mut self.sway,
            "flex" => &mut self.flex,
            "walk_curl" => &mut self.walk_curl,
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Rig {
    pub parts: &'static [RigPart],
    pub windup: Pose,
    pub attack: Pose,
    pub hurt: Pose,
    pub roll: Pose,
    pub sheet: SheetPose,
}

impl Rig {
    /// The rig's height from the ground at rest.
    pub fn height(&self) -> f32 {
        self.parts.iter().map(|p| -p.y + p.hh).fold(0.0, f32::max)
    }
}

/// A puppet's whole pose: the flat pose (shift, tilt, squash) and how the puppet's sheet is held in 3D, both for
/// the puppet facing right. `draw_rig` mirrors them by the facing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose3 {
    pub flat: Pose,
    pub sheet: Sheet,
    /// A spin in the puppet's own plane about its middle, in radians (the roll), on top of the flat pose's tilt.
    pub spin: f32,
    /// How far the whole puppet bows as one sheet of paper: the angle its top reaches, in radians, with the
    /// curve growing evenly from the feet (positive bows back, away from the camera). On top of `sheet.lean`.
    pub curl: f32,
}

impl Pose3 {
    /// Standing as drawn: no shift, tilt or squash, the sheet flat to the camera.
    pub const REST: Pose3 = Pose3 {
        flat: Pose::REST,
        sheet: Sheet::FLAT,
        spin: 0.0,
        curl: 0.0,
    };
}

/// The walk cycle and a clock, which the animation record does not carry: they come from the drawing side.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Gait {
    /// Drawing time in seconds, offset per puppet, for trembles, shakes and wobbles.
    pub clock: f32,
    /// Walk steps taken; the puppet flips between its two walk tilts each whole step.
    pub steps: f32,
    /// How far each walk tilt leans, and how high the off step hops (negative is up).
    pub lean: f32,
    pub hop: f32,
}

/// How long the pop upright at the cancel point takes, in seconds.
const POP_TIME: f32 = 0.12;
/// Where an enemy's recovery, which nothing cancels, starts to straighten up, as a share of it.
const ENEMY_RISE: f32 = 0.7;

fn smooth(k: f32) -> f32 {
    let k = k.clamp(0.0, 1.0);
    k * k * (3.0 - 2.0 * k)
}

/// A stop-motion shake in -1..1 that changes `rate` times a second.
fn jitter(clock: f32, rate: f32) -> f32 {
    ((clock * rate).floor() * 1.7).sin()
}

/// The turn, for the puppet facing right, that points its front along the ground direction (`dx`, `dy`), at most
/// `most` either way. A negative turn swings the front towards the camera (down the screen).
fn aim_turn(face: f32, dx: f32, dy: f32, most: f32) -> f32 {
    if dx == 0.0 && dy == 0.0 {
        return 0.0;
    }
    (-dy).atan2(face * dx).clamp(-most, most)
}

/// The pose of a rig from its character's animation record (`core/src/anim.rs`), the rig's 3D numbers and the
/// gait. It reads nothing else, so a test can feed it a made-up record.
pub fn pose(rig: &Rig, n: &SheetPose, a: &Anim, g: Gait) -> Pose3 {
    use core::f32::consts::{PI, TAU};
    let k = a.k;
    let t = k * a.len;
    let aim = aim_turn(a.face, a.dx, a.dy, n.aim);
    let mut sheet = Sheet::FLAT;
    let mut spin = 0.0;
    let mut curl = 0.0;
    let off_step = (g.steps.floor() as i32) & 1 == 1;
    let walk = Pose {
        tilt: if off_step { -g.lean } else { g.lean },
        dy: if off_step { g.hop } else { 0.0 },
        ..Pose::REST
    };
    let flat = match a.phase {
        A_WALK => {
            let s = (g.steps * PI).sin();
            sheet.lift = n.bob * s.abs();
            sheet.turn = n.sway * s;
            curl = n.walk_curl * (g.steps * PI * 0.5).sin();
            walk
        }
        A_STARTUP => {
            // Turn to the skill's direction early, lean back as it charges, hold and tremble over the last fifth.
            sheet.turn = aim * smooth(k * 3.0);
            sheet.lean = n.charge * smooth(k / 0.8);
            if k > 0.8 {
                let r = (k - 0.8) / 0.2;
                sheet.turn += n.tremble * r * jitter(g.clock, 40.0);
                sheet.lean += n.tremble * r * jitter(g.clock + 0.37, 40.0);
            }
            Pose::REST.mix(&rig.windup, (k * 3.0).min(1.0))
        }
        A_ACTIVE => {
            let s = (k * 4.0).min(1.0);
            sheet.turn = aim;
            sheet.lean = n.charge + (n.strike - n.charge) * s;
            rig.windup.mix(&rig.attack, s)
        }
        A_RECOVERY if a.cancel >= 0.0 => {
            if k < a.cancel {
                // Sag until the cancel point.
                let s = smooth(k / a.cancel * 2.0);
                sheet.turn = aim;
                sheet.lean = n.strike + (n.sag - n.strike) * s;
                sheet.bend = n.sag_bend * s;
                rig.attack.mix(&Pose::REST, 0.5 * s)
            } else {
                // Upright at once at the cancel point, with a small hop.
                let u = if a.len > 0.0 {
                    ((k - a.cancel) * a.len / POP_TIME).min(1.0)
                } else {
                    1.0
                };
                sheet.lift = n.pop * (u * PI).sin();
                Pose::REST
            }
        }
        A_RECOVERY => {
            // An enemy sags, then straightens up over the end of its recovery.
            let s = smooth(k / ENEMY_RISE * 2.0);
            let up = 1.0 - smooth((k - ENEMY_RISE) / (1.0 - ENEMY_RISE));
            sheet.turn = aim * up;
            sheet.lean = (n.strike + (n.sag - n.strike) * s) * up;
            sheet.bend = n.sag_bend * s * up;
            Pose::REST.mix(&rig.attack.mix(&Pose::REST, 0.5 * s), up)
        }
        A_ROLL => {
            // Tucks and spins in its own plane, like a cartwheel seen from the front.
            let m = (t / ROLL_TIME).min(1.0);
            spin = n.roll * TAU * m;
            Pose::REST.mix(&rig.roll, (m * PI).sin())
        }
        // Hit, knocked down or stunned: the hit's spin (`a.twist`, below) shows it.
        // Only the spin: no lean, shift or squash.
        A_DOWN | A_STUNNED | A_HURT | A_DYING => Pose::REST,
        A_GRABBED => {
            sheet.lean = n.grab * smooth(t / 0.1);
            sheet.turn = n.shake * jitter(g.clock, 30.0);
            sheet.bend = n.shake * jitter(g.clock + 0.5, 30.0);
            rig.hurt
        }
        _ => walk,
    };
    // A hit spins the sheet round about its vertical axis (`crate::twist`): a swing back and forth that dies away,
    // or whole turns for a heavy hit. The twist is in the world, so it is mirrored back for a puppet facing left.
    sheet.turn += a.twist * a.face;
    // Bend the paper: turn part of the lean into a bow from the feet. A bow whose top reaches angle C ends about
    // as high as a rigid lean of C / 2, so the lean's share is doubled. Lying down and being pinned stay rigid.
    if a.phase != A_DOWN && a.phase != A_GRABBED {
        let f = n.flex.clamp(0.0, 1.0);
        curl += 2.0 * f * sheet.lean;
        sheet.lean *= 1.0 - f;
    }
    Pose3 {
        flat,
        sheet,
        spin,
        curl,
    }
}

/// How a puppet is drawn this frame.
#[derive(Clone, Copy, Debug)]
pub struct Look {
    pub x: f32,
    pub y: f32,
    /// 1 facing right, -1 facing left.
    pub face: f32,
    /// Drawn size; hit areas do not change.
    pub scale: f32,
    pub flash: f32,
    pub alpha: f32,
    pub seed: f32,
    /// The held part's angle, while swinging.
    pub swing: Option<f32>,
    /// Blends every part's colour halfway to this one (the Dragon's stance).
    pub tint: Option<[f32; 3]>,
    /// Added to the pose's sheet, already mirrored: the quick turn through edge-on when the puppet turns round.
    pub sheet: Sheet,
    /// The rig's jointed puppet, posed (`Game::bone_pose`): the rig's id and where each bone is. `None` draws the
    /// rig's own parts.
    pub bones: Option<(usize, BonePose)>,
}

/// How far apart a puppet's parts stand, front to back, in world units, in their order in the rig. It only
/// decides the drawing order after a turn; it does not move the parts.
const LAYER: f32 = 1.0;
/// Most parts a rig can have, counting the held part and a jointed puppet's bones.
const MAX_RIG_PARTS: usize = 16 + MAX_BONES;
/// How far apart a jointed puppet's pieces stand, front to back, as a share of `LAYER`: together they take up
/// less than the one layer of the part they stand in for.
const BONE_LAYER: f32 = 1.0 / (MAX_BONES as f32 + 1.0);

/// A turn in 3D as a matrix, rows first.
type Turn3 = [[f32; 3]; 3];

/// One turn after another: `b` first, then `a`.
fn times(a: Turn3, b: Turn3) -> Turn3 {
    let mut m = [[0.0; 3]; 3];
    for (i, row) in m.iter_mut().enumerate() {
        for (j, v) in row.iter_mut().enumerate() {
            *v = (0..3).map(|k| a[i][k] * b[k][j]).sum();
        }
    }
    m
}

/// A point turned.
fn carry(m: Turn3, v: [f32; 3]) -> [f32; 3] {
    [0, 1, 2].map(|i| m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2])
}

/// The turn by `angle` about one axis, as `orient` and the shader's `sheetPoint` make it: 0 the level axis (a lean,
/// and the turn of the paper along a bend), 1 the upright one (a turn), 2 the one towards the camera (a rotation
/// in the sheet's plane).
fn about(axis: usize, angle: f32) -> Turn3 {
    let (c, s) = (angle.cos(), angle.sin());
    match axis {
        0 => [[1.0, 0.0, 0.0], [0.0, c, -s], [0.0, s, c]],
        1 => [[c, 0.0, s], [0.0, 1.0, 0.0], [-s, 0.0, c]],
        _ => [[c, -s, 0.0], [s, c, 0.0], [0.0, 0.0, 1.0]],
    }
}

/// The lean, turn and rotation in its plane that hold a sheet as `m` does: the shader rotates a sheet in its
/// plane, then turns it, then leans it. There are two ways to write it; this is the one whose turn shows the same
/// side of the paper as `near` does. Edge-on, lean and rotation turn about the same line, and the lean is `lean`.
fn angles(m: Turn3, near: f32, lean: f32) -> (f32, f32, f32) {
    let st = m[0][2].clamp(-1.0, 1.0);
    let side = 1f32.copysign(near.cos());
    let ct = side * (1.0 - st * st).sqrt();
    if ct.abs() < 1e-3 {
        let sum = m[1][0].atan2(m[1][1]);
        let rot = if st > 0.0 { sum - lean } else { sum + lean };
        return (lean, st.atan2(ct), rot);
    }
    (
        (-m[1][2] * side).atan2(m[2][2] * side),
        st.atan2(ct),
        (-m[0][1] * side).atan2(m[0][0] * side),
    )
}

/// The part a jointed puppet's pieces stand in for, as it would be placed: its centre, half height and rotation.
/// And the piece's own joint: where its pin is on the flat puppet, and the piece it is pinned to, by its place
/// among the placed parts (none for a piece pinned to nothing).
#[derive(Clone, Copy)]
struct Host {
    x: f32,
    y: f32,
    hh: f32,
    rot: f32,
    pin: (f32, f32),
    parent: Option<usize>,
}

/// A sheet as the shader draws it (`sheetPoint` in `src/shader.wgsl`): an arc about its own middle.
#[derive(Clone, Copy)]
struct Lain {
    /// Its middle on the flat puppet, and its rotation there.
    x: f32,
    y: f32,
    rot: f32,
    /// Its middle in 3D, from the puppet's ground point.
    at: [f32; 3],
    /// How it is held: its rotation in its plane, then its turn, then its lean.
    held: Turn3,
    /// Its bend, over `top`: half its height with the pad.
    bend: f32,
    top: f32,
}

impl Lain {
    /// A point of the flat puppet, from the sheet's middle and along its sides.
    fn local(&self, x: f32, y: f32) -> (f32, f32) {
        let (c, s) = (self.rot.cos(), self.rot.sin());
        let (dx, dy) = (x - self.x, y - self.y);
        (dx * c + dy * s, dy * c - dx * s)
    }

    /// Where the arc carries such a point, before the sheet is held, and how far it has turned the paper there.
    fn arc(&self, x: f32, y: f32) -> ([f32; 3], f32) {
        let th = self.bend * y / self.top;
        if self.bend.abs() > 1e-4 {
            let r = self.top / self.bend;
            ([x, th.sin() * r, (1.0 - th.cos()) * r], th)
        } else {
            ([x, y, 0.0], th)
        }
    }

    /// The sheet of a piece pinned to this one at `pin`, a point of the flat puppet: the piece's middle `(x, y)`
    /// and rotation there, and half its height with the pad. At the pin the piece lies on this sheet, with its
    /// paper running as this sheet's does, so the joint stays closed however the sheet is bent; the piece bends
    /// only along its own height, so what it cannot follow shows at its free end.
    fn pinned(&self, x: f32, y: f32, rot: f32, top: f32, pin: (f32, f32)) -> Lain {
        let (on, th) = {
            let (x, y) = self.local(pin.0, pin.1);
            self.arc(x, y)
        };
        // It bends as this sheet does along its own height: all of the bend when it stands as this sheet does,
        // none when it lies across it.
        let apart = rot - self.rot;
        let mut piece = Lain {
            x,
            y,
            rot,
            at: [0.0; 3],
            held: self.held,
            bend: self.bend * top / self.top * apart.cos() * apart.cos(),
            top,
        };
        let (own, turned) = {
            let (x, y) = piece.local(pin.0, pin.1);
            piece.arc(x, y)
        };
        piece.held = times(
            times(self.held, about(0, th)),
            times(about(2, apart), about(0, -turned)),
        );
        let (a, b) = (carry(self.held, on), carry(piece.held, own));
        piece.at = [
            self.at[0] + a[0] - b[0],
            self.at[1] + a[1] - b[1],
            self.at[2] + a[2] - b[2],
        ];
        piece
    }
}

/// One part placed for drawing, before it is sorted by depth.
#[derive(Clone, Copy, Default)]
struct Placed {
    depth: f32,
    /// A bone's place among the pieces of its part (0 for anything else), and that part: a jointed puppet's pieces
    /// are one sheet, so they are ordered against the rest of the puppet, and bend, as that part does.
    piece: f32,
    host: Option<Host>,
    /// A piece that shows no paper edge (`Bone::edge`).
    edgeless: bool,
    /// Its bend, and its lean on top of the whole puppet's.
    lean: f32,
    bend: f32,
    /// A piece's turn on top of the whole puppet's: on a bent sheet a piece off its middle faces another way.
    turn: f32,
    /// Towards the camera from the ground point, without the layer: what the shader fades by.
    z: f32,
    x: f32,
    y: f32,
    hw: f32,
    hh: f32,
    rot: f32,
    part: f32,
    seed: f32,
    color: [f32; 4],
}

impl Game {
    /// How the ?debug toggle holds a puppet: turning round and round, leaning, lifting and bending, each puppet
    /// out of step with the others.
    pub(crate) fn debug_sheet(&self, seed: f32) -> Sheet {
        let t = self.anim + seed * 7.0;
        Sheet {
            turn: t * 1.6,
            lean: 0.6 * (t * 1.1).sin(),
            lift: 12.0 * (0.5 + 0.5 * (t * 2.3).sin()),
            bend: 0.5 * (t * 1.7).sin(),
        }
    }

    /// Draw a rig in a pose: each part placed by the flat pose (tilted about the ground point, squashed, mirrored
    /// by facing), then the whole puppet turned, leaned and lifted in 3D about its ground point by the pose's sheet
    /// and the look's, and its parts drawn back to front.
    pub(crate) fn draw_rig(&mut self, rig: &Rig, p3: Pose3, look: Look) {
        // A jointed puppet: its bones, copied out so the drawing below can borrow the game.
        let mut bones = [None::<Bone>; MAX_BONES];
        let mut jointed = None;
        if let Some((id, at)) = look.bones {
            if let Some(Some(sk)) = self.skeletons.get(id) {
                for (slot, b) in bones.iter_mut().zip(&sk.bones) {
                    *slot = Some(*b);
                }
                jointed = Some((sk.host, sk.flat.clamp(0.0, 1.0), sk.joined, at));
            }
        }
        // The bones move the body themselves, so the rig's own whole-puppet pose is turned down. Of its squash only
        // what scales both ways alike is kept. A quad cannot shear, so a lopsided squash would scale each turned
        // piece along its own sides and not along the puppet's, and the pieces would slip along their seams.
        let pose = match jointed {
            Some((_, keep, ..)) => {
                let kept = Pose::REST.mix(&p3.flat, keep);
                let even = (kept.sx * kept.sy).sqrt();
                Pose {
                    sx: even,
                    sy: even,
                    ..kept
                }
            }
            None => p3.flat,
        };
        let (f, s) = (look.face, look.scale);
        let tilt = (pose.tilt + p3.spin) * f;
        // A spinning puppet turns about its middle, not its feet.
        let pivot = if p3.spin != 0.0 {
            rig.height() * 0.5 * s
        } else {
            0.0
        };
        let (c, sn) = (tilt.cos(), tilt.sin());
        let sheet = if self.debug_spin {
            self.debug_sheet(look.seed)
        } else {
            Sheet {
                turn: p3.sheet.turn * f + look.sheet.turn,
                lean: p3.sheet.lean + look.sheet.lean,
                lift: p3.sheet.lift * s + look.sheet.lift,
                bend: p3.sheet.bend + look.sheet.bend,
            }
        };
        let mut placed = [Placed::default(); MAX_RIG_PARTS];
        let mut n = 0;
        let mut held = None;
        for (k, p) in rig.parts.iter().enumerate().take(MAX_RIG_PARTS) {
            let tc = match look.tint {
                Some(t) => [
                    (p.color[0] + t[0]) * 0.5,
                    (p.color[1] + t[1]) * 0.5,
                    (p.color[2] + t[2]) * 0.5,
                ],
                None => p.color,
            };
            let color = [tc[0], tc[1], tc[2], look.alpha];
            let seed = (look.seed + k as f32 * 0.17).fract();
            if p.held {
                if let Some(a) = look.swing {
                    // Out in front and swinging, on top of the body.
                    let (ox, oy) = (f * 12.0 * s + pose.dx * f, -42.0 * s + pose.dy);
                    held = Some(Placed {
                        x: ox,
                        y: oy,
                        hw: p.hw * s * f,
                        hh: p.hh * s,
                        rot: a * f,
                        part: p.part,
                        seed,
                        color,
                        ..Placed::default()
                    });
                    continue;
                }
            }
            if let Some((.., at)) = jointed.filter(|j| j.0 == p.part) {
                // The bones stand in for this part: each piece where its clip puts it, about the part's centre.
                // They share one seed, so the whole drawing boils together and lines meet across the cuts.
                let first = n;
                for (b, m) in bones.iter().zip(&at) {
                    let Some(b) = b else { break };
                    if n >= MAX_RIG_PARTS {
                        break;
                    }
                    let (bx, by) = m.apply(b.cx, b.cy);
                    let (rot, wx, wy) = m.quad();
                    // A point given from the part's centre, on the flat puppet.
                    let flat = |x: f32, y: f32| {
                        let (ox, oy) =
                            ((p.x + x) * f * s * pose.sx, (p.y + y) * s * pose.sy + pivot);
                        (
                            ox * c - oy * sn + pose.dx * f,
                            ox * sn + oy * c - pivot + pose.dy,
                        )
                    };
                    let (x, y) = flat(bx, by);
                    let pin = m.apply(b.px, b.py);
                    // Where the part they stand in for would be.
                    let host = flat(0.0, 0.0);
                    placed[n] = Placed {
                        depth: k as f32,
                        piece: b.order * BONE_LAYER,
                        host: Some(Host {
                            x: host.0,
                            y: host.1,
                            hh: p.hh * s * pose.sy,
                            rot: p.rot * f + tilt,
                            pin: flat(pin.0, pin.1),
                            parent: usize::try_from(b.parent).ok().map(|up| first + up),
                        }),
                        edgeless: !b.edge,
                        x,
                        y,
                        hw: b.hw * wx * s * pose.sx * f,
                        hh: b.hh * wy * s * pose.sy,
                        rot: (p.rot + rot) * f + tilt,
                        part: b.part,
                        seed,
                        color,
                        ..Placed::default()
                    };
                    n += 1;
                }
                continue;
            }
            let (ox, oy) = (p.x * f * s * pose.sx, p.y * s * pose.sy + pivot);
            let (rx, ry) = (ox * c - oy * sn, ox * sn + oy * c);
            placed[n] = Placed {
                depth: k as f32,
                x: rx + pose.dx * f,
                y: ry - pivot + pose.dy,
                hw: p.hw * s * pose.sx * f,
                hh: p.hh * s * pose.sy,
                rot: p.rot * f + tilt,
                part: p.part,
                seed,
                color,
                ..Placed::default()
            };
            n += 1;
        }
        if let Some(h) = held {
            if n < MAX_RIG_PARTS {
                placed[n] = Placed {
                    depth: rig.parts.len() as f32,
                    ..h
                };
                n += 1;
            }
        }
        // Bow the puppet as one sheet: each part moves onto an arc rising from the feet, leans as far as the arc
        // has turned at its height, and bends with the arc's curvature. Then turn the puppet about its ground point.
        // A part's layer only counts towards its depth, so a puppet at rest is drawn exactly where and in the order
        // it always was.
        let height = (rig.height() * s).max(1.0);
        let curl = if self.debug_spin { 0.0 } else { p3.curl };
        let kappa = curl / height;
        // Where the arc puts a point `y` above the ground: its height and how far back it has gone.
        let bow = |y: f32| {
            let h = (-y).max(0.0);
            if y > 0.0 || kappa.abs() <= 1e-6 {
                (y, 0.0)
            } else {
                (
                    -(kappa * h).sin() / kappa,
                    -(1.0 - (kappa * h).cos()) / kappa,
                )
            }
        };
        // The sheets a jointed puppet's pieces lie in, by their place among the placed parts.
        let mut lain = [None::<Lain>; MAX_RIG_PARTS];
        for k in 0..n {
            let q = &mut placed[k];
            let h = (-q.y).max(0.0);
            let (y0, z0) = bow(q.y);
            q.lean = kappa * h;
            // The shader bends a sheet by the angle from its middle to its quad's edge (half height plus its pad);
            // bowing back curves both edges away from the camera.
            q.bend = -kappa * (q.hh.abs() + SHEET_PAD);
            let mut at = orient([q.x, y0, z0], sheet.turn, sheet.lean);
            match q.host {
                None => q.bend += sheet.bend,
                // A piece is a patch of the sheet it was cut from. That sheet is the part it stands in for, bowed
                // and bent as that part would be drawn; a piece pinned to another lies on that piece, which is the
                // sheet it has to meet. A sheet that stands flat leaves its pieces where the flat pose put them.
                Some(host) => {
                    let top = host.hh.abs() + SHEET_PAD;
                    let bend = sheet.bend - kappa * top;
                    if bend.abs() > 1e-4 || kappa.abs() > 1e-6 {
                        let on = host.parent.and_then(|up| lain[up]).unwrap_or_else(|| {
                            let (hy, hz) = bow(host.y);
                            let lean = sheet.lean + kappa * (-host.y).max(0.0);
                            let stood = times(about(0, sheet.lean), about(1, sheet.turn));
                            Lain {
                                x: host.x,
                                y: host.y,
                                rot: host.rot,
                                at: carry(stood, [host.x, hy, hz]),
                                held: times(
                                    times(about(0, lean), about(1, sheet.turn)),
                                    about(2, host.rot),
                                ),
                                bend,
                                top,
                            }
                        });
                        let piece = on.pinned(q.x, q.y, q.rot, q.hh.abs() + SHEET_PAD, host.pin);
                        // The paper turns about the sheet's own level line, which is the screen's only while the
                        // sheet faces the camera upright, so the piece gets the turn, lean and rotation that
                        // together hold it as the sheet is held there.
                        let (l, t, r) = angles(piece.held, sheet.turn, sheet.lean);
                        q.lean = l - sheet.lean;
                        q.turn = t - sheet.turn;
                        q.rot = r;
                        q.bend = piece.bend;
                        at = (piece.at[0], piece.at[1] + piece.at[2] * PITCH, piece.at[2]);
                        lain[k] = Some(piece);
                    }
                }
            }
            let (x, y, z) = at;
            q.z = z;
            // A bone is ordered with the part it stands in for, which the turn puts behind the parts it was in front
            // of when the puppet shows its back. Among that part's pieces it keeps its place in the stack on both
            // sides: the pieces are one drawing, and the back shows all of its lines through the paper, where a
            // reversed stack would lay the rest piece's plain paper over the face.
            let (ax, ay) = q.host.map_or((q.x, q.y), |h| (h.x, h.y));
            let (ay, az) = bow(ay);
            q.depth = orient([ax, ay, az + q.depth * LAYER], sheet.turn, sheet.lean).2
                + orient([0.0, 0.0, q.piece * LAYER], sheet.turn, sheet.lean)
                    .2
                    .abs();
            q.x = x;
            q.y = y;
        }
        // Back to front; a stable insertion sort, since rigs have a handful of parts. Two pieces go by their place in
        // the stack itself, because edge-on or lying down their depths are too close to tell apart.
        let over = |a: &Placed, b: &Placed| match (a.host, b.host) {
            (Some(_), Some(_)) => a.piece > b.piece,
            _ => a.depth > b.depth,
        };
        for i in 1..n {
            let mut j = i;
            while j > 0 && over(&placed[j - 1], &placed[j]) {
                placed.swap(j - 1, j);
                j -= 1;
            }
        }
        let reach = rig.height() * s;
        let placed = &placed[..n];
        let Some((_, _, joined, _)) = jointed else {
            for q in placed {
                self.put_rig_sheet(q, look, sheet, reach, 0.0);
            }
            return;
        };
        // The pieces come one after another (they share their part's place in the order). A part after them is in
        // front of the puppet's drawing.
        let pieces = placed.iter().position(|q| q.host.is_some()).map(|a| {
            let b = placed.iter().rposition(|q| q.host.is_some()).unwrap_or(a);
            (a, b)
        });
        let front = |k: usize| pieces.is_some_and(|(_, b)| k > b);
        // A jointed puppet's pieces overlap, so every piece's ground shadow is drawn before any piece: no
        // piece's shadow falls on another, and the puppet's shadow is the one its whole drawing would cast. Each
        // pixel takes one of them, so the ground is no darker where two overlap: first what the parts' paper
        // covers whole, then the soft edges round that. A part in front of the pieces (a sword held out) is another
        // sheet, whose shadow falls on them: what its paper covers whole it draws after them, just before its
        // sheet, as it does with no joints, and here it only takes that ground, so nothing else darkens it.
        let first = self.inst.len();
        for (k, q) in placed.iter().enumerate() {
            if front(k) {
                self.put_rig_sheet(q, look, sheet, reach, SHADOW_MASK);
            }
        }
        for flag in [SHADOW_ONLY, SHADOW_SOFT] {
            for (k, q) in placed.iter().enumerate() {
                if flag == SHADOW_SOFT || !front(k) {
                    self.put_rig_sheet(q, look, sheet, reach, flag);
                }
            }
        }
        self.rank_first(first);
        for (k, q) in placed.iter().enumerate() {
            if q.host.is_none() {
                if front(k) {
                    self.put_rig_sheet(q, look, sheet, reach, SHADOW_ONLY);
                }
                self.put_rig_sheet(q, look, sheet, reach, NO_SHADOW);
            } else if let Some((a, b)) = pieces.filter(|p| p.0 == k) {
                self.put_pieces(&placed[a..=b], look, sheet, reach, joined);
            }
        }
    }

    /// Draw a jointed puppet's pieces, back to front, without their ground shadows.
    fn put_pieces(
        &mut self,
        pieces: &[Placed],
        look: Look,
        sheet: Sheet,
        reach: f32,
        joined: bool,
    ) {
        let edged = |q: &&Placed| !q.edgeless;
        if look.alpha < 0.999 {
            // See-through, the puppet fades as one sheet: each pixel shows one piece's paper edge and one piece,
            // the one in front (`SHEET_MASK` in `defs.rs`).
            let first = self.inst.len();
            for q in pieces.iter().filter(edged) {
                self.put_rig_sheet(q, look, sheet, reach, EDGE_ONLY);
            }
            self.rank_first(first);
            let masks = self.inst.len();
            for q in pieces {
                self.put_rig_sheet(q, look, sheet, reach, SHEET_MASK);
            }
            let sheets = self.inst.len();
            for q in pieces {
                self.put_rig_sheet(q, look, sheet, reach, NO_SHADOW_NO_EDGE);
            }
            self.rank_masks(masks, sheets);
        } else if joined {
            // Joined pieces are one sheet: its paper edges go under all of them, so none shows along a cut, then
            // all its paper, so no piece's margin lies on another piece's drawing, then the drawings.
            for q in pieces.iter().filter(edged) {
                self.put_rig_sheet(q, look, sheet, reach, EDGE_ONLY);
            }
            for flag in [PAPER_ONLY, NO_MARGIN] {
                for q in pieces {
                    self.put_rig_sheet(q, look, sheet, reach, flag);
                }
            }
        } else {
            // Cut pieces each keep their own edge and margin.
            for q in pieces {
                let flag = if q.edgeless {
                    NO_SHADOW_NO_EDGE
                } else {
                    NO_SHADOW
                };
                self.put_rig_sheet(q, look, sheet, reach, flag);
            }
        }
    }

    /// Rank the instances drawn since instance `first` so that each pixel takes only the first of them to reach
    /// it (`RANK` in `defs.rs`): the renderer draws instance `i` at depth `i`, nearer than all before it, and
    /// these in turn at the depths of the last of them back to the first.
    fn rank_first(&mut self, first: usize) {
        let n = self.inst.len() - first;
        debug_assert!(n as f32 <= RANK_ZERO);
        for (j, i) in self.inst[first..].iter_mut().enumerate() {
            let shift = n as f32 - 1.0 - 2.0 * j as f32;
            i.part += RANK * (RANK_ZERO + shift);
        }
    }

    /// Rank a see-through puppet's pieces, drawn as masks since instance `masks` and then as themselves since
    /// instance `sheets`, both back to front: each mask at the depth of its own piece. The masks leave each pixel
    /// at the depth of the piece in front there, so of the pieces only that one draws on it.
    fn rank_masks(&mut self, masks: usize, sheets: usize) {
        let shift = (sheets - masks) as f32;
        debug_assert!(shift < RANK_ZERO);
        for (k, i) in self.inst[masks..].iter_mut().enumerate() {
            let shift = if masks + k < sheets { shift } else { 0.0 };
            i.part += RANK * (RANK_ZERO + shift);
        }
    }

    fn put_rig_sheet(&mut self, q: &Placed, look: Look, sheet: Sheet, reach: f32, flag: f32) {
        self.part_flag = flag;
        self.put_sheet(
            look.x + q.x,
            look.y + q.y,
            q.hw,
            q.hh,
            q.rot,
            q.part,
            look.flash,
            q.seed,
            q.color,
            Sheet {
                turn: sheet.turn + q.turn,
                lean: sheet.lean + q.lean,
                bend: q.bend,
                ..sheet
            },
            (q.z, reach),
        );
        self.part_flag = 0.0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bot::Bot;
    use crate::defs::*;
    use core::f32::consts::{FRAC_PI_2, PI, TAU};

    fn look(sheet: Sheet) -> Look {
        Look {
            x: 0.0,
            y: 0.0,
            face: 1.0,
            scale: 1.0,
            flash: 0.0,
            alpha: 1.0,
            seed: 0.3,
            swing: None,
            tint: None,
            sheet,
            bones: None,
        }
    }

    const REST: Pose3 = Pose3::REST;

    fn drawn_pose(p3: Pose3, sheet: Sheet) -> Vec<Inst> {
        let mut game = Game::new(3);
        game.set_view(640.0, 360.0);
        game.cam = (0.0, 0.0);
        game.inst.clear();
        game.draw_rig(&RIGS[RG_PLAYER], p3, look(sheet));
        game.inst.clone()
    }

    fn drawn(sheet: Sheet) -> Vec<Inst> {
        drawn_pose(REST, sheet)
    }

    fn ids(v: &[Inst]) -> Vec<f32> {
        v.iter().map(|i| i.part % PART_SLOTS).collect()
    }

    fn head(v: &[Inst]) -> Inst {
        *v.iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_HEAD)
            .unwrap()
    }

    /// A made-up animation record for the player: facing right, acting to the right, never hit.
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

    /// How far a pose tips the puppet's top back: its rigid lean, plus its bow, which reaches about as high as a
    /// rigid lean of half its angle.
    fn tip(p: Pose3) -> f32 {
        p.sheet.lean + 0.5 * p.curl
    }

    fn posed(a: &Anim) -> Pose3 {
        let rig = &RIGS[RG_PLAYER];
        pose(rig, &rig.sheet, a, Gait::default())
    }

    #[test]
    fn instances_are_eighteen_floats() {
        assert_eq!(core::mem::size_of::<Inst>(), INST_FLOATS * 4);
        assert_eq!(INST_FLOATS, 18);
    }

    #[test]
    fn far_parts_carry_their_depth() {
        // At rest every part is at depth zero, so the look does not change.
        assert!(drawn(Sheet::FLAT).iter().all(|i| i.depth == 0.0));
        // Lying back, the head is further from the camera than the body.
        let flat = drawn(Sheet {
            lean: core::f32::consts::FRAC_PI_2,
            ..Sheet::FLAT
        });
        let body = *flat
            .iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_BODY)
            .unwrap();
        assert!(head(&flat).depth < body.depth && body.depth < 0.0);
        assert!(flat.iter().all(|i| i.reach == RIGS[RG_PLAYER].height()));
    }

    #[test]
    fn every_sheet_key_names_a_number() {
        let mut n = SheetPose::default();
        for k in SHEET_KEYS {
            assert!(n.field_mut(k).is_some(), "{k}");
        }
        let mut game = Game::new(1);
        game.set_pose(RG_BLOT, 1, 0.9);
        assert_eq!(game.sheet_pose[RG_BLOT].charge, 0.9);
    }

    #[test]
    fn a_puppet_at_rest_is_flat_and_in_rig_order() {
        let inst = drawn(Sheet::FLAT);
        let rig: Vec<f32> = RIGS[RG_PLAYER].parts.iter().map(|p| p.part).collect();
        assert_eq!(ids(&inst), rig);
        for (i, p) in inst.iter().zip(RIGS[RG_PLAYER].parts) {
            assert_eq!((i.x, i.y), (p.x, p.y));
            assert_eq!((i.turn, i.lean, i.lift, i.bend), (0.0, 0.0, 0.0, 0.0));
        }
        // Standing still is the rest pose.
        assert_eq!(posed(&rec(A_IDLE, 0.0, 0.0)), REST);
    }

    #[test]
    fn parts_reorder_when_a_puppet_turns_round() {
        let front = drawn(Sheet::FLAT);
        let back = drawn(Sheet {
            turn: PI,
            ..Sheet::FLAT
        });
        let mut reversed = ids(&front);
        reversed.reverse();
        assert_eq!(ids(&back), reversed);
        // Seen from behind, a part on the right is now on the left.
        assert!((head(&back).x + head(&front).x).abs() < 1e-3);
        assert!(back.iter().all(|i| i.turn == PI));
    }

    #[test]
    fn lying_back_shortens_a_puppet_and_lift_is_passed_on() {
        // The camera looks down, so a puppet lying on its back still shows at `PITCH` of its height.
        let upright = drawn(Sheet::FLAT);
        let leaned = drawn(Sheet {
            lean: FRAC_PI_2,
            lift: 9.0,
            ..Sheet::FLAT
        });
        assert!((head(&leaned).y - head(&upright).y * PITCH).abs() < 1e-3);
        assert!(leaned.iter().all(|i| i.lift == 9.0));
    }

    #[test]
    fn the_charging_pose_faces_the_skills_direction() {
        // Within the rig's `aim`, the puppet's front points exactly along the skill's direction on the ground.
        let most = RIGS[RG_PLAYER].sheet.aim;
        for (face, dx, dy) in [
            (1.0, 0.8, 0.6),
            (1.0, 0.8, -0.6),
            (-1.0, -0.8, 0.6),
            (-1.0, -0.8, -0.6),
            (1.0, 1.0, 0.0),
        ] {
            let a = Anim {
                face,
                dx,
                dy,
                ..rec(A_STARTUP, 0.75, 0.4)
            };
            let turn = posed(&a).sheet.turn * face;
            // The front is +x before the mirror; z, towards the camera, is down the screen on the ground.
            let (x, _, z) = orient([face, 0.0, 0.0], turn, 0.0);
            assert!(
                (x - dx).abs() < 1e-4 && (z - dy).abs() < 1e-4,
                "{face} {dx} {dy}: {x} {z}"
            );
        }
        // Straight down the screen, it turns only as far as `aim`, so it never goes edge-on.
        let down = Anim {
            dx: 0.0,
            dy: 1.0,
            ..rec(A_STARTUP, 0.75, 0.4)
        };
        assert!((posed(&down).sheet.turn + most).abs() < 1e-5);
        // It leans back as it charges.
        let lean = |k| tip(posed(&rec(A_STARTUP, k, 0.4)));
        assert!(lean(0.0) < lean(0.4) && lean(0.4) < lean(0.79));
        assert!(lean(0.79) > 0.0);
        // And snaps forward on the strike.
        assert!(tip(posed(&rec(A_ACTIVE, 0.5, 0.1))) < 0.0);
    }

    #[test]
    fn the_recovery_pose_changes_at_the_cancel_point() {
        let at = |k| {
            posed(&Anim {
                cancel: 0.5,
                ..rec(A_RECOVERY, k, 0.4)
            })
        };
        let (before, after) = (at(0.49), at(0.51));
        let sag = RIGS[RG_PLAYER].sheet.sag;
        assert!((tip(before) - sag).abs() < 1e-3);
        assert!(before.sheet.bend > 0.0);
        assert_eq!(
            (after.sheet.lean, after.sheet.bend, after.curl),
            (0.0, 0.0, 0.0)
        );
        assert_eq!(after.flat, Pose::REST);
        // It pops: a small hop just after the cancel point.
        assert!(after.sheet.lift > 0.0);
        assert!(at(1.0).sheet.lift.abs() < 1e-3);
    }

    #[test]
    fn a_hit_turns_the_sheet_by_its_twist_and_nothing_else() {
        let twisted = |twist, face| {
            posed(&Anim {
                twist,
                face,
                hit_dmg: 30.0,
                hit_age: 0.05,
                ..rec(A_HURT, 0.0, 0.0)
            })
        };
        let rest = twisted(0.0, 1.0);
        // The twist turns the sheet about its vertical axis; it does not lean, bend or tilt it.
        let t = twisted(1.2, 1.0);
        assert!((t.sheet.turn - rest.sheet.turn - 1.2).abs() < 1e-5);
        assert_eq!(
            (t.sheet.lean, t.sheet.bend, t.flat),
            (rest.sheet.lean, rest.sheet.bend, rest.flat)
        );
        // The twist is in the world: facing left, the pose's turn is mirrored so it draws the same way round.
        assert!((twisted(1.2, -1.0).sheet.turn + 1.2).abs() < 1e-5);
        // Knocked down or stunned, the twist shows the same way.
        for phase in [A_DOWN, A_STUNNED] {
            let p = posed(&Anim {
                twist: 2.0,
                ..rec(phase, 0.0, 0.0)
            });
            assert!((p.sheet.turn - 2.0).abs() < 1e-5 && p.sheet.lean == 0.0);
        }
    }

    #[test]
    fn flex_bows_the_paper_instead_of_tipping_it() {
        // Charging, part of the lean becomes a bow; lying down stays a rigid lean.
        let charge = posed(&rec(A_STARTUP, 0.8, 0.4));
        let f = RIGS[RG_PLAYER].sheet.flex;
        assert!(charge.curl > 0.0 && f > 0.0);
        assert!((tip(charge) - RIGS[RG_PLAYER].sheet.charge).abs() < 1e-3);
        assert_eq!(posed(&rec(A_DOWN, 0.5, 0.9)).curl, 0.0);
        // Drawn, the bow leans the head further back than the body and curves both away from the camera.
        let bowed = drawn_pose(Pose3 { curl: 0.8, ..REST }, Sheet::FLAT);
        let body = *bowed
            .iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_BODY)
            .unwrap();
        assert!(head(&bowed).lean > body.lean && body.lean > 0.0);
        assert!(head(&bowed).bend < 0.0 && body.bend < 0.0);
        // The head goes back, so it is further from the camera and lower on the screen than standing.
        assert!(head(&bowed).depth < 0.0);
        // Bowing forward does the opposite.
        let forward = drawn_pose(Pose3 { curl: -0.8, ..REST }, Sheet::FLAT);
        assert!(
            head(&forward).lean < 0.0 && head(&forward).bend > 0.0 && head(&forward).depth > 0.0
        );
    }

    #[test]
    fn walking_bows_back_and_forth() {
        let at = |steps| {
            let rig = &RIGS[RG_BLOT];
            pose(
                rig,
                &rig.sheet,
                &rec(A_WALK, 0.0, 0.0),
                Gait {
                    steps,
                    ..Gait::default()
                },
            )
            .curl
        };
        assert!(at(1.0) > 0.0 && at(3.0) < 0.0);
    }

    #[test]
    fn grabbed_is_pinned_flat() {
        assert!(posed(&rec(A_GRABBED, 0.5, 3.0)).sheet.lean > 1.3);
    }

    #[test]
    fn a_roll_spins_once_in_its_own_plane() {
        let len = ROLL_TIME + ROLL_RECOVER;
        let at = |k: f32| posed(&rec(A_ROLL, k, len));
        assert_eq!(at(0.0).spin, 0.0);
        let mut last = 0.0;
        for i in 1..=20 {
            let p = at(i as f32 / 20.0);
            assert!(p.spin >= last);
            // A cartwheel facing the camera: the sheet never turns about its vertical axis.
            assert_eq!(p.sheet.turn, 0.0);
            last = p.spin;
        }
        assert!((last - TAU).abs() < 1e-5);
        // Halfway, it is upside down about its middle: the head is below the body.
        let half = drawn_pose(at(0.5 * ROLL_TIME / len), Sheet::FLAT);
        let body = *half
            .iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_BODY)
            .unwrap();
        assert!(head(&half).y > body.y);
    }

    #[test]
    fn turning_round_passes_through_edge_on() {
        let mut game = Game::new(1);
        let mut a = rec(A_IDLE, 0.0, 0.0);
        game.anims = vec![a];
        game.turn_round();
        assert_eq!(game.facing(&a), (1.0, 0.0));
        a.face = -1.0;
        game.anims = vec![a];
        let mut seen = vec![];
        for _ in 0..10 {
            game.anim += 0.02;
            game.turn_round();
            seen.push(game.facing(&a));
        }
        // Old facing turning towards edge-on, then the new facing turning back from it, then done.
        assert!(seen[0].0 == 1.0 && seen[0].1 > 0.0);
        assert!(seen.iter().any(|&(f, t)| f == -1.0 && t < 0.0));
        assert!(seen.iter().all(|&(_, t)| t.abs() <= FRAC_PI_2));
        assert_eq!(*seen.last().unwrap(), (-1.0, 0.0));
    }

    #[test]
    fn drawing_changes_only_the_drawing() {
        let run = |spin: bool, flat: bool| {
            let mut game = Game::new(11);
            game.set_view(640.0, 360.0);
            game.set_debug_spin(spin);
            if flat {
                game.sheet_pose = [SheetPose::default(); N_RIGS];
            }
            game.running = true;
            game.enter_room(0);
            let mut bot = Bot::default();
            let mut turned = false;
            for _ in 0..(60 * 20) {
                game.input = bot.input(&game);
                game.update(1.0 / 60.0);
                if game.choosing {
                    game.choose(0);
                }
                turned |= game.inst.iter().any(|i| i.lean != 0.0 || i.lift != 0.0);
            }
            (game.state_hash(), turned)
        };
        let (posed, posed_moved) = run(false, false);
        let (spun, spun_moved) = run(true, false);
        let (flat, _) = run(false, true);
        assert_eq!(posed, spun);
        assert_eq!(posed, flat);
        assert!(posed_moved && spun_moved);
    }
    #[test]
    fn a_rig_the_editor_holds_stands_still() {
        // Standing, the reaper hops a little on every other step; held by the rig editor she does not.
        let heights = |still: bool| {
            let mut game = Game::new(11);
            game.set_view(640.0, 360.0);
            game.rig_still[RG_PLAYER] = still;
            game.running = true;
            game.enter_room(0);
            let mut seen: Vec<i32> = Vec::new();
            for _ in 0..120 {
                game.update(1.0 / 60.0);
                let body = game
                    .inst
                    .iter()
                    .find(|i| part_of(i) == P_PLAYER_BODY)
                    .unwrap();
                let y = (body.y * 100.0).round() as i32;
                if !seen.contains(&y) {
                    seen.push(y);
                }
            }
            seen.len()
        };
        assert!(heights(false) > 1);
        assert_eq!(heights(true), 1);
    }

    /// The player's rig with its body cut into two pieces: one as big as the body's own quad, one pinned to it.
    fn jointed(edge: bool) -> (Game, crate::bones::Skeleton) {
        use crate::bones::{Bone, Skeleton};
        let body = RIGS[RG_PLAYER]
            .parts
            .iter()
            .find(|p| p.part == P_PLAYER_BODY)
            .unwrap();
        let bone = |parent, part, cx, cy, hw, hh, order, edge| Bone {
            parent,
            part,
            cx,
            cy,
            hw,
            hh,
            px: 0.0,
            py: 0.0,
            order,
            edge,
        };
        let sk = Skeleton {
            host: P_PLAYER_BODY,
            bones: vec![
                bone(-1, P_PLAYER_BONE_0, 0.0, 0.0, body.hw, body.hh, 0.0, true),
                bone(0, P_PLAYER_BONE_1, 5.0, -20.0, 10.0, 12.0, 1.0, edge),
            ],
            ..Default::default()
        };
        let mut game = Game::new(3);
        game.set_view(640.0, 360.0);
        game.cam = (0.0, 0.0);
        game.skeletons[RG_PLAYER] = Some(sk.clone());
        (game, sk)
    }

    fn drawn_jointed(edge: bool, pose: crate::bones::BonePose) -> Vec<Inst> {
        drawn_held(edge, false, pose, Sheet::FLAT)
    }

    /// The jointed puppet, its seams cut or joined, held in 3D.
    fn drawn_held(
        edge: bool,
        joined: bool,
        pose: crate::bones::BonePose,
        sheet: Sheet,
    ) -> Vec<Inst> {
        let (mut game, _) = jointed(edge);
        game.skeletons[RG_PLAYER].as_mut().unwrap().joined = joined;
        game.inst.clear();
        let mut l = look(sheet);
        l.bones = Some((RG_PLAYER, pose));
        game.draw_rig(&RIGS[RG_PLAYER], REST, l);
        game.inst.clone()
    }

    /// The flag on a piece of a jointed puppet (`SHADOW_ONLY`, `NO_SHADOW`, ...), as a count of `NO_SHADOW`s.
    fn flag(i: &Inst) -> f32 {
        (i.part / NO_SHADOW).floor() % FLAGS
    }

    /// The part id of an instance, without its boil pose, flag or rank.
    fn part_of(i: &Inst) -> f32 {
        i.part % PART_SLOTS
    }

    /// The depth the renderer draws instance `k` at, as its place in the order: its own, moved by its rank.
    fn step(v: &[Inst], k: usize) -> f32 {
        let field = (v[k].part / RANK).floor();
        let shift = if field > 0.0 { field - RANK_ZERO } else { 0.0 };
        k as f32 + shift
    }

    /// The flags of the instances of one part, in the order they are drawn.
    fn flags_of(v: &[Inst], part: f32) -> Vec<f32> {
        v.iter().filter(|i| part_of(i) == part).map(flag).collect()
    }

    #[test]
    fn a_jointed_puppets_shadows_are_ranked_back_to_front() {
        use crate::bones::{Affine, MAX_BONES};
        for joined in [false, true] {
            let v = drawn_held(true, joined, [Affine::ID; MAX_BONES], Sheet::FLAT);
            let rank = |k: usize| step(&v, k);
            // The ground shadows come before anything else of the puppet.
            let n = v
                .iter()
                .position(|i| ![2.0, 5.0, 9.0].contains(&flag(i)))
                .unwrap();
            let shadows: Vec<usize> = (0..n).collect();
            // First the part in front of the pieces (the head) takes the ground its shadow covers whole, which it
            // draws itself later; then what each other part's paper covers whole; then every part's soft edge.
            assert_eq!(flags_of(&v, P_PLAYER_HEAD), [9.0, 5.0, 2.0, 1.0]);
            assert_eq!(part_of(&v[0]), P_PLAYER_HEAD);
            let parts = (n - 2) / 2;
            assert!(parts >= 3 && n == 2 + 2 * parts);
            assert!(shadows[1..=parts].iter().all(|&k| flag(&v[k]) == 2.0));
            assert!(shadows[1 + parts..].iter().all(|&k| flag(&v[k]) == 5.0));
            for k in 1..=parts {
                assert_eq!(part_of(&v[k]), part_of(&v[k + parts]));
            }
            assert_eq!(part_of(&v[n - 1]), P_PLAYER_HEAD);
            // Each lies further away than the one before it, so it leaves the pixels that one took, and none
            // as far as anything drawn before the puppet.
            for w in shadows.windows(2) {
                assert_eq!(rank(w[1]), rank(w[0]) - 1.0);
            }
            assert_eq!(rank(*shadows.last().unwrap()), 0.0);
            // The rest keeps its place, in front of every shadow.
            for k in shadows.len()..v.len() {
                assert_eq!(rank(k), k as f32);
            }
            // The rank leaves the part, its pose and its flag readable.
            assert!(v.iter().all(|i| part_of(i) < PART_SLOTS && flag(i) <= 9.0));
        }
    }

    #[test]
    fn a_part_in_front_of_the_pieces_casts_its_shadow_on_them() {
        use crate::bones::{Affine, MAX_BONES};
        // The scythe is behind the body, and swung it is held out in front.
        let draw = |swing: Option<f32>| {
            let (mut game, _) = jointed(true);
            game.inst.clear();
            let mut l = look(Sheet::FLAT);
            l.swing = swing;
            l.bones = Some((RG_PLAYER, [Affine::ID; MAX_BONES]));
            game.draw_rig(&RIGS[RG_PLAYER], REST, l);
            game.inst.clone()
        };
        // Behind: its shadow with the rest of the puppet's, one a pixel, and none with its sheet.
        assert_eq!(flags_of(&draw(None), P_SCYTHE), [2.0, 5.0, 1.0]);
        // In front: it takes the ground its shadow covers whole before any other shadow of the puppet is drawn,
        // leaves the soft edge with the others', and draws that shadow itself after the pieces, before its sheet.
        let v = draw(Some(0.3));
        assert_eq!(flags_of(&v, P_SCYTHE), [9.0, 5.0, 2.0, 1.0]);
        let at = |part: f32, f: f32| {
            v.iter()
                .position(|i| part_of(i) == part && flag(i) == f)
                .unwrap()
        };
        assert!(at(P_SCYTHE, 9.0) < at(P_PLAYER_BONE_0, 2.0));
        assert!(step(&v, at(P_SCYTHE, 9.0)) > step(&v, at(P_PLAYER_BONE_0, 2.0)));
        assert!(at(P_SCYTHE, 2.0) > at(P_PLAYER_BONE_1, 1.0));
        assert_eq!(at(P_SCYTHE, 1.0), at(P_SCYTHE, 2.0) + 1);
        // Drawn in its own place, over all before it.
        assert_eq!(step(&v, at(P_SCYTHE, 2.0)), at(P_SCYTHE, 2.0) as f32);
    }

    #[test]
    fn a_see_through_puppet_shows_one_piece_a_pixel() {
        use crate::bones::{Affine, MAX_BONES};
        for joined in [false, true] {
            let (mut game, _) = jointed(true);
            game.skeletons[RG_PLAYER].as_mut().unwrap().joined = joined;
            game.inst.clear();
            let mut l = look(Sheet::FLAT);
            l.alpha = 0.4;
            l.bones = Some((RG_PLAYER, [Affine::ID; MAX_BONES]));
            game.draw_rig(&RIGS[RG_PLAYER], REST, l);
            let v = game.inst.clone();
            // Shadow and its soft edge, then the paper edge, the mask and the piece.
            for part in [P_PLAYER_BONE_0, P_PLAYER_BONE_1] {
                assert_eq!(flags_of(&v, part), [2.0, 5.0, 4.0, 6.0, 3.0]);
            }
            let at = |part: f32, f: f32| {
                v.iter()
                    .position(|i| part_of(i) == part && flag(i) == f)
                    .unwrap()
            };
            let (back, top) = (P_PLAYER_BONE_0, P_PLAYER_BONE_1);
            // All the masks come before any piece, each at the depth of its own piece, which keeps its place: the
            // piece in front is the nearer, so the masks leave each pixel to it.
            assert!(at(top, 6.0) < at(back, 3.0));
            for part in [back, top] {
                assert_eq!(step(&v, at(part, 6.0)), at(part, 3.0) as f32);
                assert_eq!(step(&v, at(part, 3.0)), at(part, 3.0) as f32);
                // A piece carries a rank all the same, which tells the renderer to draw it whole or not at all.
                assert_eq!((v[at(part, 3.0)].part / RANK).floor(), RANK_ZERO);
            }
            assert!(at(back, 3.0) < at(top, 3.0));
            // The paper edges go one a pixel, like the shadows.
            assert_eq!(at(top, 4.0), at(back, 4.0) + 1);
            assert_eq!(step(&v, at(back, 4.0)), at(top, 4.0) as f32);
            assert_eq!(step(&v, at(top, 4.0)), at(back, 4.0) as f32);
            // The puppet's other parts are drawn as ever.
            assert_eq!(flags_of(&v, P_SCYTHE), [2.0, 5.0, 1.0]);
        }
    }

    #[test]
    fn a_jointed_puppet_draws_its_pieces_in_place_of_the_host() {
        use crate::bones::{Affine, MAX_BONES};
        let v = drawn_jointed(true, [Affine::ID; MAX_BONES]);
        let of = |part: f32| flags_of(&v, part);
        assert!(of(P_PLAYER_BODY).is_empty());
        // Each piece three times: its ground shadow and that shadow's soft edge, then the piece without one, so no
        // piece's shadow falls on another.
        assert_eq!(of(P_PLAYER_BONE_0), [2.0, 5.0, 1.0]);
        assert_eq!(of(P_PLAYER_BONE_1), [2.0, 5.0, 1.0]);
        let last_shadow = v.iter().rposition(|i| flag(i) == 5.0).unwrap();
        let first_sheet = v.iter().position(|i| flag(i) == 1.0).unwrap();
        assert!(last_shadow < first_sheet);
        // The pinned piece lies on the one it is pinned to.
        let at = |part: f32| {
            v.iter()
                .position(|i| i.part % PART_SLOTS == part && flag(i) == 1.0)
                .unwrap()
        };
        assert!(at(P_PLAYER_BONE_0) < at(P_PLAYER_BONE_1));
        // The puppet's parts behind the pieces go the same way, so their shadows lie under all of it.
        assert_eq!(of(P_SCYTHE), [2.0, 5.0, 1.0]);
    }

    #[test]
    fn a_piece_at_rest_lies_where_its_host_part_would() {
        use crate::bones::{Affine, MAX_BONES};
        let whole = drawn(Sheet::FLAT);
        let host = whole
            .iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_BODY)
            .unwrap();
        let v = drawn_jointed(true, [Affine::ID; MAX_BONES]);
        let piece = v
            .iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_BONE_0)
            .unwrap();
        for (a, b) in [
            (piece.x, host.x),
            (piece.y, host.y),
            (piece.hw, host.hw),
            (piece.hh, host.hh),
            (piece.rot, host.rot),
        ] {
            assert!((a - b).abs() < 1e-4, "{a} is not {b}");
        }
        // The other piece is where its bone puts it from the host's middle.
        let pinned = v
            .iter()
            .find(|i| i.part % PART_SLOTS == P_PLAYER_BONE_1)
            .unwrap();
        assert!((pinned.x - host.x - 5.0).abs() < 1e-4);
        assert!((pinned.y - host.y + 20.0).abs() < 1e-4);
    }

    #[test]
    fn a_jointed_puppet_keeps_only_an_even_squash() {
        use crate::bones::{Affine, MAX_BONES};
        // All of the whole-puppet pose is kept, so only the squash's own handling shows.
        let draw = |flat: Pose| {
            let (mut game, _) = jointed(true);
            game.skeletons[RG_PLAYER].as_mut().unwrap().flat = 1.0;
            game.inst.clear();
            let mut l = look(Sheet::FLAT);
            l.bones = Some((RG_PLAYER, [Affine::ID; MAX_BONES]));
            game.draw_rig(&RIGS[RG_PLAYER], Pose3 { flat, ..REST }, l);
            game.inst.clone()
        };
        let piece = |v: &[Inst], part: f32| *v.iter().find(|i| part_of(i) == part).unwrap();
        let rest = draw(Pose::REST);
        // A squash that widens as much as it flattens leaves the pieces as they were.
        let lopsided = draw(Pose {
            sx: 1.25,
            sy: 0.8,
            ..Pose::REST
        });
        // One that grows the puppet grows every piece, and its place above the ground, alike both ways.
        let grown = draw(Pose {
            sx: 1.44,
            sy: 1.0,
            ..Pose::REST
        });
        for part in [P_PLAYER_BONE_0, P_PLAYER_BONE_1] {
            let (a, b, c) = (
                piece(&rest, part),
                piece(&lopsided, part),
                piece(&grown, part),
            );
            for (was, same, more) in [
                (a.x, b.x, c.x),
                (a.y, b.y, c.y),
                (a.hw, b.hw, c.hw),
                (a.hh, b.hh, c.hh),
            ] {
                assert!((same - was).abs() < 1e-3, "{same} is not {was}");
                assert!((more - was * 1.2).abs() < 1e-3, "{more} is not {was} * 1.2");
            }
        }
    }

    #[test]
    fn a_clip_moves_a_piece_and_what_is_pinned_to_it() {
        use crate::bones::{Affine, MAX_BONES};
        let rest = drawn_jointed(true, [Affine::ID; MAX_BONES]);
        let (_, sk) = jointed(true);
        // The first piece shifted: the pose a clip would give, with the pinned piece carried along.
        let shift = Affine {
            tx: 7.0,
            ty: -3.0,
            ..Affine::ID
        };
        let mut pose = [Affine::ID; MAX_BONES];
        pose[0] = shift;
        pose[1] = shift;
        assert_eq!(sk.placed(1, &pose[1]).0, 12.0);
        let moved = drawn_jointed(true, pose);
        for part in [P_PLAYER_BONE_0, P_PLAYER_BONE_1] {
            let find = |v: &[Inst]| *v.iter().find(|i| i.part % PART_SLOTS == part).unwrap();
            let (a, b) = (find(&rest), find(&moved));
            assert!((b.x - a.x - 7.0).abs() < 1e-4);
            assert!((b.y - a.y + 3.0).abs() < 1e-4);
        }
    }

    #[test]
    fn a_puppets_pieces_keep_their_order_on_the_back() {
        use crate::bones::{Affine, MAX_BONES};
        let order = |turn, lean| -> Vec<f32> {
            let sheet = Sheet {
                turn,
                lean,
                ..Sheet::FLAT
            };
            drawn_held(true, false, [Affine::ID; MAX_BONES], sheet)
                .iter()
                .filter(|i| flag(i) == 1.0)
                .map(|i| i.part % PART_SLOTS)
                .collect()
        };
        let pieces = |v: &[f32]| -> Vec<f32> {
            v.iter()
                .copied()
                .filter(|&p| p == P_PLAYER_BONE_0 || p == P_PLAYER_BONE_1)
                .collect()
        };
        let front = order(0.0, 0.0);
        for (turn, lean) in [
            (PI, 0.0),
            (PI, 0.4),
            (2.5, 0.0),
            (FRAC_PI_2, 0.0),
            (0.0, FRAC_PI_2),
        ] {
            let v = order(turn, lean);
            assert_eq!(pieces(&v), [P_PLAYER_BONE_0, P_PLAYER_BONE_1], "{turn}");
        }
        // The puppet's other parts still swap sides round them: the scythe is behind the body from the front and
        // in front of it from the back, and the pieces stay together.
        let at = |v: &[f32], part| v.iter().position(|&p| p == part).unwrap();
        let back = order(PI, 0.0);
        assert!(at(&front, P_SCYTHE) < at(&front, P_PLAYER_BONE_0));
        assert!(at(&back, P_SCYTHE) > at(&back, P_PLAYER_BONE_1));
        assert_eq!(at(&back, P_PLAYER_BONE_1), at(&back, P_PLAYER_BONE_0) + 1);
    }

    #[test]
    fn joined_pieces_draw_their_edges_under_all_of_them() {
        use crate::bones::{Affine, MAX_BONES};
        let v = drawn_held(true, true, [Affine::ID; MAX_BONES], Sheet::FLAT);
        let of = |part: f32| flags_of(&v, part);
        // Shadow and its soft edge, then the paper edge, then its paper, then its drawing.
        assert_eq!(of(P_PLAYER_BONE_0), [2.0, 5.0, 4.0, 7.0, 8.0]);
        assert_eq!(of(P_PLAYER_BONE_1), [2.0, 5.0, 4.0, 7.0, 8.0]);
        // Every edge under all the paper, and all the paper under every drawing: one sheet with one margin.
        let last = |f: f32| v.iter().rposition(|i| flag(i) == f).unwrap();
        let first = |f: f32| v.iter().position(|i| flag(i) == f).unwrap();
        assert!(last(4.0) < first(7.0) && last(7.0) < first(8.0));
        // A part that is not a piece keeps its edge with its sheet.
        assert_eq!(of(P_SCYTHE), [2.0, 5.0, 1.0]);
        // A piece from inside the drawing has no edge at all.
        let v = drawn_held(false, true, [Affine::ID; MAX_BONES], Sheet::FLAT);
        assert_eq!(flags_of(&v, P_PLAYER_BONE_1), [2.0, 5.0, 7.0, 8.0]);
    }

    #[test]
    fn a_puppets_pieces_bend_as_one_sheet() {
        use crate::bones::{Affine, MAX_BONES};
        for turn in [0.0, PI] {
            let bent = Sheet {
                turn,
                bend: 0.5,
                ..Sheet::FLAT
            };
            let v = drawn_held(true, true, [Affine::ID; MAX_BONES], bent);
            let of = |part: f32| *v.iter().find(|i| i.part % PART_SLOTS == part).unwrap();
            let (rest, pinned) = (of(P_PLAYER_BONE_0), of(P_PLAYER_BONE_1));
            // As big as the host, a piece bends and leans as the host does.
            assert!((rest.bend - 0.5).abs() < 1e-5 && rest.lean.abs() < 1e-5);
            // Where both cover the sheet, their normals agree: the angle of the bend at a height `y` below the
            // host's middle, on each piece from its own middle, `at` below the host's.
            let angle = |i: &Inst, at: f32, y: f32| {
                let side = turn.cos();
                side * i.lean + i.bend * (y - at) / (i.hh + SHEET_PAD)
            };
            for y in [-30.0, -20.0, -10.0] {
                assert!((angle(&rest, 0.0, y) - angle(&pinned, -20.0, y)).abs() < 1e-3);
            }
            // And the pinned piece's middle is where the bend carries that point of the host (`sheetPoint` in
            // the shader), not on the flat sheet: so it stays on the host.
            let top = rest.hh + SHEET_PAD;
            let th = 0.5 * -20.0 / top;
            let on = orient(
                [5.0, th.sin() / 0.5 * top, (1.0 - th.cos()) / 0.5 * top],
                turn,
                0.0,
            );
            assert!((pinned.x - rest.x - on.0).abs() < 1e-3);
            assert!((pinned.y - rest.y - on.1).abs() < 1e-3);
            let flat = orient([5.0, -20.0, 0.0], turn, 0.0);
            assert!((on.1 - flat.1).abs() > 0.5);
            // The other parts take the whole bend, as they always did.
            assert_eq!(of(P_SCYTHE).bend, 0.5);
        }
    }

    /// Where the shader draws a point of an instance's flat quad (`sheetPoint` and `project` in
    /// `src/shader.wgsl`): on the screen, and how far towards the camera.
    fn on_sheet(i: &Inst, l: [f32; 2]) -> [f32; 3] {
        let top = i.hh.abs() + SHEET_PAD;
        let mut b = [l[0], l[1], 0.0];
        if i.bend.abs() > 1e-4 {
            let th = i.bend * l[1] / top;
            b = [
                l[0],
                th.sin() / i.bend * top,
                (1.0 - th.cos()) / i.bend * top,
            ];
        }
        let (c, s) = (i.rot.cos(), i.rot.sin());
        let (x, y, z) = orient(
            [b[0] * c - b[1] * s, b[0] * s + b[1] * c, b[2]],
            i.turn,
            i.lean,
        );
        [i.x + x, i.y + y - i.lift, i.depth + z]
    }

    /// The jointed puppet and the same puppet in one piece, both kept in the whole-puppet pose `p3` and held by
    /// `sheet`: the part the pieces stand in for, and the pieces as `pose` puts them.
    fn host_and_pieces(p3: Pose3, sheet: Sheet, pose: crate::bones::BonePose) -> (Inst, [Inst; 2]) {
        let whole = drawn_pose(p3, sheet);
        let host = *whole.iter().find(|i| part_of(i) == P_PLAYER_BODY).unwrap();
        let (mut game, _) = jointed(true);
        game.skeletons[RG_PLAYER].as_mut().unwrap().flat = 1.0;
        game.inst.clear();
        let mut l = look(sheet);
        l.bones = Some((RG_PLAYER, pose));
        game.draw_rig(&RIGS[RG_PLAYER], p3, l);
        let piece = |part: f32| {
            *game
                .inst
                .iter()
                .find(|i| part_of(i) == part && flag(i) == 1.0)
                .unwrap()
        };
        (host, [piece(P_PLAYER_BONE_0), piece(P_PLAYER_BONE_1)])
    }

    /// Ways to hold a puppet: its sheet, how far it bows, and its tilt in its own plane.
    fn holds() -> [(Sheet, f32, f32); 8] {
        let held = |turn, lean, bend| Sheet {
            turn,
            lean,
            bend,
            lift: 3.0,
        };
        [
            (held(0.0, 0.0, 0.5), 0.0, 0.0),
            (held(0.6, -0.3, 0.5), 0.0, 0.0),
            (held(2.5, 0.4, -0.4), 0.0, 0.2),
            (held(PI, -0.2, 0.3), 0.0, -0.3),
            // Bowed from the feet, as a lunge does, and bowed and bent at once, as its recovery does.
            (held(-0.6, -0.1, 0.0), -0.5, 0.0),
            (held(0.6, -0.1, 0.5), -0.5, 0.3),
            (held(4.0, 0.2, 0.3), 0.6, -0.25),
            // Edge-on.
            (held(FRAC_PI_2, 0.3, 0.4), 0.3, 0.1),
        ]
    }

    #[test]
    fn a_puppets_pieces_lie_on_its_sheet() {
        use crate::bones::{Affine, MAX_BONES};
        // However the puppet is held, bowed and bent, a piece at rest is a patch of the sheet its part would be:
        // every corner of it is drawn where that point of the part is.
        for (sheet, curl, tilt) in holds() {
            let p3 = Pose3 {
                flat: Pose { tilt, ..Pose::REST },
                curl,
                ..REST
            };
            let (host, pieces) = host_and_pieces(p3, sheet, [Affine::ID; MAX_BONES]);
            for (piece, at) in pieces.iter().zip([[0.0, 0.0], [5.0, -20.0]]) {
                for corner in [
                    [0.0, 0.0],
                    [-1.0, -1.0],
                    [1.0, -1.0],
                    [-1.0, 1.0],
                    [1.0, 1.0],
                ] {
                    let l = [corner[0] * piece.hw.abs(), corner[1] * piece.hh];
                    let (a, b) = (
                        on_sheet(piece, l),
                        on_sheet(&host, [at[0] + l[0], at[1] + l[1]]),
                    );
                    for k in 0..3 {
                        assert!(
                            (a[k] - b[k]).abs() < 2e-2,
                            "{a:?} is not {b:?} (turn {}, bow {curl}, tilt {tilt})",
                            sheet.turn
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn a_turned_piece_stays_on_at_its_pin() {
        use crate::bones::{Affine, MAX_BONES};
        // A piece a clip has turned is still on the piece it is pinned to: at its pin it lies on that sheet, and
        // near the pin its paper runs as that sheet's does. (It bends only along its own height, so further out
        // it leaves the sheet a little: at its free end, not at the joint.)
        let by = 0.7f32;
        let mut pose = [Affine::ID; MAX_BONES];
        let (c, s) = (by.cos(), by.sin());
        // Turned about its own middle, which carries its pin (the part's centre, at rest) off to `pin`.
        let pin = [5.0 - (5.0 * c + 20.0 * s), -20.0 - (5.0 * s - 20.0 * c)];
        pose[1] = Affine {
            a: c,
            b: s,
            c: -s,
            d: c,
            tx: pin[0],
            ty: pin[1],
        };
        for (sheet, curl, tilt) in holds() {
            let p3 = Pose3 {
                flat: Pose { tilt, ..Pose::REST },
                curl,
                ..REST
            };
            let (host, pieces) = host_and_pieces(p3, sheet, pose);
            let piece = &pieces[1];
            for l in [[0.0f32, 0.0], [1.0, 0.0], [0.0, 1.0], [-1.0, -1.0]] {
                // From the piece's middle its pin is where it was at rest, and from the part's it is at `pin`.
                let own = [l[0] - 5.0, l[1] + 20.0];
                let on = [pin[0] + l[0] * c - l[1] * s, pin[1] + l[0] * s + l[1] * c];
                let (a, b) = (on_sheet(piece, own), on_sheet(&host, on));
                for k in 0..3 {
                    assert!(
                        (a[k] - b[k]).abs() < 3e-2,
                        "{a:?} is not {b:?} (turn {}, bow {curl}, tilt {tilt})",
                        sheet.turn
                    );
                }
            }
            // Its middle is off the sheet by now, which a piece placed by its middle would not be.
            let (a, b) = (on_sheet(piece, [0.0, 0.0]), on_sheet(&host, [5.0, -20.0]));
            assert!((0..3).any(|k| (a[k] - b[k]).abs() > 3e-2));
        }
    }

    #[test]
    fn a_piece_from_inside_the_drawing_shows_no_paper_edge() {
        use crate::bones::{Affine, MAX_BONES};
        let v = drawn_jointed(false, [Affine::ID; MAX_BONES]);
        let flags: Vec<f32> = v
            .iter()
            .filter(|i| i.part % PART_SLOTS == P_PLAYER_BONE_1)
            .map(flag)
            .collect();
        assert_eq!(flags, [2.0, 5.0, 3.0]);
    }
}
