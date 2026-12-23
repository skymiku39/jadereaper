//! Shared definitions: the instance format sent to the renderer, constants, and a tiny RNG.
//!
//! Part ids, event types, enemy kinds, skills and moves are generated into `content.rs` from `content/game.json`
//! (see `tools/content.mjs`) and re-exported here, as are elements and cards.

pub use crate::content::*;

/// One paper cutout drawn by the renderer. 18 floats, 72 bytes.
///
/// Each part is a sheet of paper oriented in 3D around its centre (`x`, `y`): `rot` turns it in its own plane,
/// then `turn`, `lean` and `bend` (see `Sheet`) set it in 3D, and the renderer projects it with the fixed camera.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Inst {
    pub x: f32,
    pub y: f32,
    /// Half width. A negative value mirrors the part horizontally.
    pub hw: f32,
    pub hh: f32,
    pub rot: f32,
    /// Part id plus `PART_SLOTS` times the line boil pose (see `Game::put`), plus a flag (`NO_SHADOW` to
    /// `SHADOW_MASK`) for a part of a jointed puppet, plus its rank where it has one (`RANK`).
    pub part: f32,
    /// 0..1, flashes the part white when hit.
    pub flash: f32,
    /// Per-instance random value, used for shape variety and the line boil pose.
    pub seed: f32,
    pub color: [f32; 4],
    pub turn: f32,
    pub lean: f32,
    pub lift: f32,
    pub bend: f32,
    /// How far the part's centre is towards the camera from its puppet's ground point, in world units, after the
    /// puppet's turn and lean (negative is further away). The shader fades far paper into the ground with it.
    pub depth: f32,
    /// The puppet's drawn height in world units, so the shader can fade by depth in puppet heights; 0 for parts
    /// that are not in a puppet, which never fade.
    pub reach: f32,
}

pub const INST_FLOATS: usize = 18;

/// How a paper sheet is held in 3D, on top of its in-plane rotation. All zero is a sheet standing flat to the
/// camera, which is how every part was drawn before. The renderer's shader (`src/shader.wgsl`) applies them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sheet {
    /// Radians about the vertical axis; positive turns the sheet's front to the right. Edge-on at a quarter
    /// turn, its back shows past that.
    pub turn: f32,
    /// Radians about the horizontal axis; positive leans the top back, away from the camera.
    pub lean: f32,
    /// World units off the ground. The sheet rises on screen, its shadow stays on the ground.
    pub lift: f32,
    /// Curl along the sheet's height, in radians from its middle to its top and bottom edges; positive curls
    /// both edges towards the camera.
    pub bend: f32,
}

impl Sheet {
    pub const FLAT: Sheet = Sheet {
        turn: 0.0,
        lean: 0.0,
        lift: 0.0,
        bend: 0.0,
    };
}

/// How steeply the fixed camera looks down at the ground, as how far up the screen a point moves per world unit
/// it lies away from the camera. Standing sheets are drawn at full height; one lying on its back shows at this
/// fraction of its height. `PITCH` in `src/shader.wgsl` must match.
pub const PITCH: f32 = 0.5;

/// How far the shader grows each part's quad past its half size, in world units, for the margin and shadow. A
/// sheet's bend is the angle from its middle to the quad's edge, so bending a part by a curvature needs it.
/// `PAD` in `src/shader.wgsl` must match.
pub const SHEET_PAD: f32 = 10.0;

/// Place a point given relative to a sheet's anchor (x right, y down, z towards the camera) by turning it by
/// `turn` about the vertical axis and leaning it by `lean`, then project it onto the screen. Matches `orient` and
/// `project` in `src/shader.wgsl`. Returns the screen offset and the depth towards the camera.
pub fn orient(p: [f32; 3], turn: f32, lean: f32) -> (f32, f32, f32) {
    let (ct, st) = (turn.cos(), turn.sin());
    let (x, y, z) = (p[0] * ct + p[2] * st, p[1], -p[0] * st + p[2] * ct);
    let (cl, sl) = (lean.cos(), lean.sin());
    let (y, z) = (y * cl - z * sl, y * sl + z * cl);
    (x, y + z * PITCH, z)
}
pub const MAX_INST: usize = 4096;

/// Where an instance stands in the world, one per instance and in the same order, for the 3D scene views (#71).
/// The flat renderer never reads it. `NOTE_FLOATS` floats: the ground point under it (x, y), what it is (an
/// `N_*` id), and the animation record of the puppet it belongs to plus one (0 for none). With the instance's
/// own centre and `depth`, a view can tell how high above its ground point a sheet's centre is
/// (`gy - y + depth * PITCH`) and so place it in 3D however it likes.
pub type Note = [f32; NOTE_FLOATS];
pub const NOTE_FLOATS: usize = 4;
/// Not marked by the caller: the ground point is the bottom of the instance's quad. The view lays flat parts and
/// sheets lying on their backs on the ground at their centre, and stands the rest on that point.
pub const N_AUTO: f32 = 0.0;
/// A part of a puppet standing on the ground point.
pub const N_PUPPET: f32 = 1.0;
/// A loose thing above the ground point: a shot, a bead, a status mark.
pub const N_LOOSE: f32 = 2.0;
/// A flying piece of paper; its height is the instance's lift.
pub const N_PAPER: f32 = 3.0;
/// A comic hit effect, drawn over everything at its height above the ground point.
pub const N_OVERLAY: f32 = 4.0;

/// Part ids run below this. The instance's part is `id + PART_SLOTS * pose`, so the renderer can pick each
/// pose's image of a traced part while the shader still finds the shape from `part % PART_SLOTS`.
pub const PART_SLOTS: f32 = 128.0;
/// Most line boil poses a part can have; the rect table holds `PART_SLOTS * MAX_POSES` entries.
pub const MAX_POSES: u32 = 8;
/// Added to an instance's part (past every `id + PART_SLOTS * pose`) to draw only its ground shadow, or
/// everything but it. A jointed puppet's pieces overlap, so their shadows are all drawn first and none falls
/// on another piece. `RECTS` and the flags in `src/shader.wgsl` must match.
///
/// The shadows are see-through, so where two pieces' shadows overlap the ground would be twice as dark, and the
/// overlaps move with the pose. So a puppet's shadows are drawn twice, each pixel taking the first that reaches it
/// (see `RANK`): `SHADOW_ONLY` draws what a part's paper covers whole, `SHADOW_SOFT` then the soft edge
/// round it, which only shows where no part's paper covers the ground whole.
pub const SHADOW_ONLY: f32 = 2.0 * PART_SLOTS * MAX_POSES as f32;
pub const NO_SHADOW: f32 = PART_SLOTS * MAX_POSES as f32;
/// Only the soft edge of its ground shadow (see `SHADOW_ONLY`).
pub const SHADOW_SOFT: f32 = 5.0 * PART_SLOTS * MAX_POSES as f32;
/// Only its ground shadow, and that drawn as nothing: it takes the pixels its shadow covers whole, so no other
/// shadow of the puppet darkens them. A part in front of a jointed puppet's pieces (a held sword) casts its
/// shadow on them, so it draws its own shadow after them, and this keeps the ground under it from being
/// darkened twice.
pub const SHADOW_MASK: f32 = 9.0 * PART_SLOTS * MAX_POSES as f32;
/// The flags run below this many `NO_SHADOW`s; past them the part carries a rank.
pub const FLAGS: f32 = 16.0;
/// One step of a rank, added to a part past the flags: `RANK * (RANK_ZERO + shift)`. The renderer draws each
/// instance nearer than those before it, as far as its depth buffer goes, and a pixel only takes what is as near
/// as what it holds, so everything draws over what came before as if there were no depth buffer at all. The
/// `shift` moves an instance that many instances along in that order. A puppet's shadows are ranked back to
/// front in turn (`Game::rank_first`), so each lies further away than those drawn before it and leaves alone the
/// pixels they took. The pieces of a see-through puppet are ranked too (`SHEET_MASK`).
pub const RANK: f32 = FLAGS * PART_SLOTS * MAX_POSES as f32;
pub const RANK_ZERO: f32 = 64.0;
/// No ground shadow and no paper edge either: a piece cut from inside the drawing, where the pieces under it show
/// the puppet's edge along its outline. A cut inside the drawing then has no thickness.
pub const NO_SHADOW_NO_EDGE: f32 = 3.0 * PART_SLOTS * MAX_POSES as f32;
/// Only the paper's edge: the pieces of a puppet whose seams are joined draw their edges under all of the pieces,
/// so an edge shows along the drawing's outline and never along a cut.
pub const EDGE_ONLY: f32 = 4.0 * PART_SLOTS * MAX_POSES as f32;
/// Only its sheet, and that as plain paper: all it covers, its margin and what its drawing covers. The pieces of
/// a puppet whose seams are joined are one sheet, with one margin round the whole drawing: so all their paper goes
/// under all their drawings (`NO_MARGIN`), and no piece's margin lies on another piece's drawing when it moves
/// over it.
pub const PAPER_ONLY: f32 = 7.0 * PART_SLOTS * MAX_POSES as f32;
/// Only its sheet, and of that only the drawing, without the paper margin round it (see `PAPER_ONLY`).
pub const NO_MARGIN: f32 = 8.0 * PART_SLOTS * MAX_POSES as f32;
/// Only its sheet, and that drawn as nothing: it takes the pixels its paper covers. A see-through puppet (the
/// player blinking after a hit) fades as one sheet, but its pieces overlap, and each blended on its own would add
/// up where they do. So every piece first takes its pixels, the ones in front from the ones behind, and then
/// draws at the same rank (`Game::rank_masks`): a pixel shows only the piece in front there. Their paper edges
/// are ranked like the shadows, one a pixel.
pub const SHEET_MASK: f32 = 6.0 * PART_SLOTS * MAX_POSES as f32;

pub const STATE_FLOATS: usize = 64;

// Button bits in `jr_input`.
pub const B_SKILL1: u32 = 1;
pub const B_SKILL2: u32 = 2;
pub const B_SKILL3: u32 = 4;
pub const B_ROLL: u32 = 8;
pub const N_BUTTONS: usize = 4;

/// How long a press is remembered, so one made just before an action can start still counts.
pub const BUFFER: f32 = 0.12;

// The roll: every character's one fixed move.
/// How long the roll moves.
pub const ROLL_TIME: f32 = 0.30;
/// Invulnerable from the start of the roll for this long.
pub const ROLL_INVULN: f32 = 0.25;
/// After the roll moves, the player recovers this long before acting or rolling again.
pub const ROLL_RECOVER: f32 = 0.14;
/// Distance covered by one roll.
pub const ROLL_DIST: f32 = 130.0;

pub const INK: [f32; 3] = [0.17, 0.15, 0.13];

/// Enemy archetype.
pub struct Kind {
    pub hp: f32,
    pub speed: f32,
    /// Collision radius.
    pub r: f32,
    /// Its puppet (an id into `RIGS`).
    pub rig: usize,
    /// Puppet pose changes per second.
    pub rate: f32,
    /// How far the puppet tilts each way as it waddles, in degrees.
    pub tilt: f32,
    /// Stagger it takes before a hit interrupts it.
    pub poise: f32,
    /// A boss: never pulled by gravity wells, never frozen, and its hits always interrupt.
    pub boss: bool,
    /// Its attacks (ids into `MOVES`).
    pub moves: &'static [usize],
}

pub struct Rng(pub u32);

impl Rng {
    pub fn next_u32(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }
    /// Uniform in 0..1.
    pub fn f(&mut self) -> f32 {
        (self.next_u32() >> 8) as f32 / 16_777_216.0
    }
    pub fn range(&mut self, a: f32, b: f32) -> f32 {
        a + (b - a) * self.f()
    }
}

pub fn hash2(x: i32, y: i32) -> u32 {
    let mut h = (x as u32).wrapping_mul(374_761_393) ^ (y as u32).wrapping_mul(668_265_263);
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    h ^ (h >> 16)
}
