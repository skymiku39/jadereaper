// Paper cutout renderer.
//
// Every instance is one paper part: a quad whose shape is either a signed
// distance function drawn here, or an image from the atlas when the part has
// an override in assets/parts.json. Cutout parts get an ink outline, a white
// paper margin and a drop shadow.
//
// Each part is a sheet of paper in 3D: it turns, leans, lifts and bends around
// its centre (the instance's last four floats), and is projected with a fixed
// parallel camera that leaves a flat sheet exactly where it always was. Its
// back is plain paper with the front's ink showing through, one fixed light at
// the upper left darkens it as it turns away, and its shadow stays on the
// ground. Plain WGSL with no compute, so a WebGL2 port can follow it.

struct Globals {
  view: vec2f,   // visible area in world units
  cam: vec2f,    // world position at the centre of the screen
  res: vec2f,    // canvas size in device pixels
  shadow: vec2f, // drop shadow offset, world units
  px: f32,       // world units per device pixel
  margin: f32,   // white cutout margin, world units
  shadow_a: f32, // drop shadow darkness
  thick: f32,     // paper thickness, world units: the edge drawn behind each sheet (0 for none)
  fade: f32,       // how far paper shifts towards the depth tone at fade_dist away from the camera
  fade_dist: f32,  // puppet heights away from the camera, from its ground point, for the full shift
  fade_tone: f32,  // what far paper shifts towards: 0 the ground, 1 shade
  fade_curve: f32, // the ramp's shape: the shift grows as (distance / fade_dist) to this power
  // The comic hit effect's touch marks (comic.numbers touch_* in content/game.json, tuned in ?fx):
  touch_a: vec4f,  // stroke width (world units), spikes, dip radius (share of the tips'), gap next to each dip
  touch_b: vec4f,  // share of spikes left out, then unused
};

// The instance's part is id + 128 * pose (core/src/defs.rs, PART_SLOTS), so traced parts show their own
// line boil pose. Parts without poses have the same rect in every pose slot.
const PART_SLOTS = 128;
const RECTS = 1024;     // PART_SLOTS * MAX_POSES
// Past the rects, the part carries a flag for a part of a jointed puppet (NO_SHADOW to SHADOW_MASK in
// core/src/defs.rs, which says what each is for): 1 draws everything but its ground shadow, 2 only its ground
// shadow, 3 neither its ground shadow nor its paper edge, 4 only its paper edge, 5 only the soft edge of its ground
// shadow, 6 only its sheet and that as nothing (it takes its pixels), 7 only its sheet as plain paper, 8 only its
// sheet without its paper margin, 9 only its ground shadow and that as nothing.
const NO_SHADOW = 1;
const SHADOW_ONLY = 2;
const NO_SHADOW_NO_EDGE = 3;
const EDGE_ONLY = 4;
const SHADOW_SOFT = 5;
const SHEET_MASK = 6;
const PAPER_ONLY = 7;
const NO_MARGIN = 8;
const SHADOW_MASK = 9;
// Past the flags, a part of a jointed puppet can carry a rank (RANK in core/src/defs.rs): how many instances
// along in the drawing order its depth is, plus RANK_ZERO.
const FLAGS = 16;
const RANK_ZERO = 64;
// The depth buffer has a step for each instance (MAX_INSTANCES in src/renderer.js, and one to spare). Instance
// `i` is drawn at step `i`, nearer than every instance before it, and a pixel takes whatever is as near as what
// it holds: so all draw over what came before, as with no depth buffer at all. Only a jointed puppet uses it,
// where its pieces overlap and each pixel must take one of them. Its ground shadows are see-through, and where
// two overlap the ground would be twice as dark: so the core ranks them the other way round, each further away
// than the ones before it, and a pixel takes only the first of them to reach it. The pieces of a see-through
// puppet would add up the same way: they are first drawn as nothing, each at the depth of its own piece, which
// leaves each pixel at the depth of the piece in front there, the only one that then draws on it.
const DEPTH_STEPS = 4097.0;

// What a layer of an instance draws (VOut.misc.x). The 3D scene views use the first three.
const K_SHEET = 0;
const K_SHADOW = 1;
const K_EDGE = 2;
// Of a jointed puppet's ground shadow: what its paper covers whole, the soft edge round that, and what a part in
// front of the pieces only takes for the shadow it draws later.
const K_SHADOW_WHOLE = 3;
const K_SHADOW_SOFT = 4;
const K_SHADOW_MASK = 5;
// Of a see-through jointed puppet: a paper edge and a piece that take a pixel whole or not at all, and the mask
// that takes a piece's pixels before any piece is drawn.
const K_EDGE_ONCE = 6;
const K_SHEET_ONCE = 7;
const K_SHEET_MASK = 8;
// Of a puppet whose seams are joined: a piece's paper alone, and its drawing alone.
const K_PAPER = 9;
const K_DRAWING = 10;

struct PartRects {
  uv: array<vec4f, RECTS>,   // atlas rect per part id and pose (x, y, w, h); w = 0 means no image
};

@group(0) @binding(0) var<uniform> G: Globals;
@group(0) @binding(1) var<uniform> P: PartRects;
@group(0) @binding(2) var atlas: texture_2d<f32>;
@group(0) @binding(3) var samp: sampler;

const INK = vec3f(0.17, 0.15, 0.13);
const PAPER = vec3f(0.965, 0.94, 0.875);
const PAD = 10.0;        // extra quad size for margin and shadow, world units; SHEET_PAD in core/src/defs.rs matches
// The cutout margin and the shadow's offset and darkness come from G, so the ?debug panel can tune them.

// The camera looks down at the ground: a point one world unit further from it shows this much higher on
// screen, so a sheet lying on its back shows at this fraction of its height. PITCH in core/src/defs.rs matches.
const PITCH = 0.5;
// Each sheet is cut into this many strips across its height, so it can bend.
const STRIPS = 8u;
const SHEET_VERTS = 48u;   // STRIPS * 6
// Paper thickness is drawn as copies of the sheet's outline stacked behind it, this many, between the shadow and the
// sheet. Where the sheet is turned, leaned or bent, they show as its edge.
const EDGE_LAYERS = 2u;
const EDGE = vec3f(0.74, 0.69, 0.6);   // the colour of the paper's cut edge
// Towards the camera, and towards the light (upper left, in front). x right, y down, z towards the camera.
const VIEW_DIR = vec3f(0.0, -0.4472136, 0.8944272);   // normalize(0, -PITCH, 1)
const LIGHT_DIR = vec3f(-0.5773503, -0.5773503, 0.5773503);
const SHADE = 0.2;         // how much darker a sheet gets turned fully away from the light
const SHOW_THROUGH = 0.22; // how strongly the front's ink shows on the back
// What far paper shifts towards: the ground's base colour (fs_bg), like haze over the floor, or a warm shade,
// like the far end sinking into shadow. White paper is close to the ground colour, so shade reads far more.
const GROUND = vec3f(0.925, 0.885, 0.79);
const DEPTH_SHADE = vec3f(0.42, 0.39, 0.36);

fn hash21(p: vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}

fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2f(1.0, 0.0)), u.x),
    mix(hash21(i + vec2f(0.0, 1.0)), hash21(i + vec2f(1.0, 1.0)), u.x),
    u.y);
}

fn fbm(p: vec2f) -> f32 {
  var a = 0.5;
  var s = 0.0;
  var q = p;
  for (var i = 0; i < 4; i++) {
    s += a * vnoise(q);
    q = q * 2.03 + vec2f(17.1, 9.2);
    a *= 0.5;
  }
  return s;
}

fn sdSeg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

fn sdBox(p: vec2f, b: vec2f) -> f32 {
  let d = abs(p) - b;
  return length(max(d, vec2f(0.0))) + min(max(d.x, d.y), 0.0);
}

fn dot2(v: vec2f) -> f32 { return dot(v, v); }

fn sdHeart(p0: vec2f) -> f32 {
  let p = vec2f(abs(p0.x), p0.y);
  if (p.y + p.x > 1.0) {
    return sqrt(dot2(p - vec2f(0.25, 0.75))) - 0.35355;
  }
  return sqrt(min(dot2(p - vec2f(0.0, 1.0)), dot2(p - 0.5 * max(p.x + p.y, 0.0)))) * sign(p.x - p.y);
}

// Touch marks (comic hit effects, core/src/comic.rs): small stars drawn round the point of contact, like the marks
// where Peni touches Noir's arm in Into the Spider-Verse. The core places, sizes and turns each star; this draws one.
// Its outline never closes: every spike is two short strokes meeting at its tip, and they stop short of the dips
// between spikes, so neighbouring spikes do not join. q is in the star's unit space (tips at about 1); the seed picks
// the spikes' lengths and which are left out. Returns the distance to the nearest stroke's centre line in those units
// (the caller gives the stroke its width).
fn touchMarks(q: vec2f, seed: f32) -> f32 {
  let spikes = i32(clamp(round(G.touch_a.y), 3.0, 16.0));
  let inner = G.touch_a.z;    // the dips' radius, as a share of the tips'
  let gap = G.touch_a.w;      // share of each stroke left out next to the dip
  let missing = G.touch_b.x;  // share of spikes left out
  let step = 6.2831853 / f32(spikes);
  var d = 1e3;
  for (var i = 0; i < spikes; i++) {
    let fi = f32(i);
    if (hash21(vec2f(fi, seed * 67.0)) < missing) { continue; }
    let ta = fi * step;
    let tip = vec2f(cos(ta), sin(ta)) * (0.75 + 0.25 * hash21(vec2f(fi + 5.0, seed * 71.0)));
    let lo = vec2f(cos(ta - step * 0.5), sin(ta - step * 0.5)) * inner;
    let hi = vec2f(cos(ta + step * 0.5), sin(ta + step * 0.5)) * inner;
    // Each stroke runs from the tip towards a dip and stops `gap` of the way short of it.
    d = min(d, sdSeg(q, tip, mix(lo, tip, gap)));
    d = min(d, sdSeg(q, tip, mix(hi, tip, gap)));
  }
  return d;
}

// d: signed distance in world units. ink: 0..1 drawn in ink. light: 0..1 drawn in paper white.
struct Shape { d: f32, ink: f32, light: f32 };

fn dab(d: f32) -> f32 { return smoothstep(0.03, -0.03, d); }

// p is in the part's own space (x right, y down), h is its half size.
fn shape(part: i32, p: vec2f, h: vec2f, seed: f32) -> Shape {
  let q = p / h;
  let m = min(h.x, h.y);
  var s = Shape(1e3, 0.0, 0.0);
  switch part {
    case P_PLAYER_BODY { // robe: bell shape with a zigzag hem and a sash
      let t = q.y * 0.5 + 0.5;
      let w = mix(0.42, 0.95, t * (0.4 + 0.6 * t));
      let hem = 1.0 - 0.14 * abs(fract(q.x * 2.0 + 0.5) * 2.0 - 1.0);
      s.d = max(abs(q.x) - w, max(q.y - hem, -q.y - 1.0)) * m;
      s.ink = 0.55 * dab(abs(q.y + 0.2) - 0.07);
    }
    case P_PLAYER_HEAD { // hood: dark face opening with two pale eyes
      s.d = (length(q) - 0.95) * m;
      let face = dab(length((q - vec2f(0.18, 0.12)) / vec2f(0.62, 0.6)) - 1.0);
      let eyes = dab(min(length(q - vec2f(0.02, 0.1)), length(q - vec2f(0.46, 0.1))) - 0.12);
      s.ink = 0.9 * face * (1.0 - eyes);
      s.light = eyes;
    }
    case P_SCYTHE { // scythe: handle and a crescent blade
      let handle = sdSeg(q, vec2f(-0.35, 1.0), vec2f(-0.35, -0.85)) - 0.08;
      let a = length(q - vec2f(0.0, -0.35)) - 0.62;
      let b = length(q - vec2f(0.05, -0.1)) - 0.68;
      let blade = max(max(a, -b), -0.45 - q.x);
      s.d = min(handle, blade) * m;
      s.light = 0.5 * dab(blade);
    }
    case P_BLOT { // ink blot spirit
      let ang = atan2(q.y, q.x);
      let r = 0.82 + 0.07 * sin(ang * 5.0 + seed * 40.0) + 0.05 * sin(ang * 3.0);
      s.d = (length(q) - r) * m;
      s.light = dab(min(length(q - vec2f(-0.2, -0.12)), length(q - vec2f(0.38, -0.12))) - 0.2);
      s.ink = dab(min(length(q - vec2f(-0.13, -0.1)), length(q - vec2f(0.45, -0.1))) - 0.09);
    }
    case P_WISP { // wisp: small body with two wings
      let body = (length(q / vec2f(0.42, 0.75)) - 1.0) * 0.42;
      let ax = abs(q.x);
      let wing = max(abs(q.y + 0.15) - (1.0 - ax) * 0.6, ax - 0.98);
      s.d = min(body, wing) * m;
      s.light = dab(min(length(q - vec2f(-0.14, -0.15)), length(q - vec2f(0.18, -0.15))) - 0.1);
    }
    case P_BRUTE, P_ELITE { // brute (19: elite, the same shape drawn bigger): horned block
      let body = sdBox(q - vec2f(0.0, 0.15), vec2f(0.5, 0.45)) - 0.3;
      let a = vec2f(abs(q.x), q.y);
      let horn = sdSeg(a, vec2f(0.4, -0.5), vec2f(0.72, -0.93)) - 0.1;
      s.d = min(body, horn) * m;
      s.light = dab(sdSeg(a, vec2f(0.14, -0.02), vec2f(0.44, -0.16)) - 0.075);
      s.ink = dab(sdSeg(q, vec2f(-0.3, 0.5), vec2f(0.3, 0.5)) - 0.045);
    }
    case P_GEM { // jade gem
      s.d = (abs(q.x) * 1.2 + abs(q.y) - 0.95) * 0.64 * m;
      s.light = 0.45 * smoothstep(0.05, -0.05, q.x + q.y + 0.1);
    }
    case P_SLASH { // slash arc, opening towards +x
      let ang = atan2(q.y, q.x);
      let t = clamp(1.0 - abs(ang) / 1.6, 0.0, 1.0);
      s.d = (abs(length(q) - 0.78) - 0.19 * t) * m;
      if (t <= 0.0) { s.d = 1e3; }
    }
    case P_TALISMAN { // talisman slip with ink marks
      s.d = sdBox(q, vec2f(0.88, 0.92)) * m;
      s.ink = 0.75 * step(abs(q.x), 0.5) * step(fract(q.y * 2.2 + 0.2), 0.32);
    }
    case P_BEAD { // bead
      s.d = (length(q) - 0.9) * m;
      s.light = 0.7 * smoothstep(0.32, 0.2, length(q - vec2f(-0.3, -0.3)));
      s.ink = dab(length(q) - 0.13);
    }
    case P_SPLAT { // ink splat
      let ang = atan2(q.y, q.x);
      let r = 0.5 + 0.45 * vnoise(vec2f(ang * 1.6 + 5.0, seed * 50.0));
      s.d = (length(q) - r) * m;
    }
    case P_GRASS { // three brush strokes of grass
      let a = sdSeg(q, vec2f(-0.45, 0.9), vec2f(-0.75, -0.2)) - 0.08;
      let b = sdSeg(q, vec2f(0.0, 0.9), vec2f(0.06, -0.8)) - 0.09;
      let c = sdSeg(q, vec2f(0.45, 0.9), vec2f(0.8, -0.35)) - 0.08;
      s.d = min(a, min(b, c)) * m;
    }
    case P_STONE { // flat stone wash
      s.d = (length(q / vec2f(0.95, 0.7)) - 1.0) * 0.7 * m;
    }
    case P_HEART { // heart
      s.d = sdHeart(vec2f(q.x * 0.62, (1.0 - q.y) * 0.52)) * m * 1.6;
      s.light = 0.4 * smoothstep(0.2, 0.1, length(q - vec2f(-0.4, -0.35)));
    }
    case P_RING { // ring
      s.d = (abs(length(q) - 0.9) - 0.05) * m;
    }
    case P_SCRAP { // paper scrap
      s.d = sdBox(q, vec2f(0.9, 0.9)) * m;
    }
    case P_CHIP, P_SHRED { // a torn-off piece of paper (chip: the ground's, tinted; shred: a puppet's or an
      // element's, with a white margin): four or five straight cut sides at uneven angles and a ragged torn edge
      var d = -1e3;
      let n = select(4, 5, fract(seed * 7.0) > 0.5);
      for (var k = 0; k < n; k++) {
        let a = (f32(k) + 0.35 * (fract(seed * f32(k * 13 + 5)) - 0.5)) * 6.2831853 / f32(n) + seed * 6.0;
        let off = 0.6 + 0.3 * fract(seed * f32(k * 29 + 11));
        d = max(d, dot(q, vec2f(cos(a), sin(a))) - off);
      }
      let torn = 0.05 * (vnoise(q * 9.0 + seed * 70.0) - 0.5);
      s.d = (d + torn) * m;
    }
    case P_CUT { // a crescent cut from paper, opening towards +x
      let ang = atan2(q.y, q.x);
      let t = clamp(1.0 - abs(ang) / 1.7, 0.0, 1.0);
      s.d = (abs(length(q) - 0.8) - 0.11 * sqrt(t)) * m;
      if (t <= 0.0) { s.d = 1e3; }
    }
    case P_STRIP { // a torn strip of paper along its height, ragged along both long sides and both ends
      let side = 0.62 + 0.12 * (vnoise(vec2f(q.y * 6.0, seed * 30.0 + sign(q.x) * 7.0)) - 0.5);
      let end = 0.9 + 0.1 * (vnoise(vec2f(q.x * 5.0, seed * 30.0 + sign(q.y) * 3.0)) - 0.5);
      s.d = max((abs(q.x) - side) * h.x, (abs(q.y) - end) * h.y);
    }
    case P_SLIP { // a plain slip of paper with slightly torn ends
      let end = 0.9 + 0.08 * (vnoise(vec2f(q.x * 6.0, seed * 20.0 + sign(q.y) * 5.0)) - 0.5);
      s.d = max((abs(q.x) - 0.85) * h.x, (abs(q.y) - end) * h.y);
    }
    case P_BOLT { // a lightning bolt cut from a paper strip: a zigzag along x, in world units
      let a = h.y * 0.55;
      let w = h.x;
      var d = sdSeg(p, vec2f(-w, 0.0), vec2f(-w * 0.5, -a));
      d = min(d, sdSeg(p, vec2f(-w * 0.5, -a), vec2f(0.0, a)));
      d = min(d, sdSeg(p, vec2f(0.0, a), vec2f(w * 0.5, -a)));
      d = min(d, sdSeg(p, vec2f(w * 0.5, -a), vec2f(w, 0.0)));
      s.d = d - h.y * 0.3;
    }
    case P_CRACK { // ink cracks torn in the ground: jagged lines running out from a small hole
      var d = length(q) - 0.12;
      for (var k = 0; k < 6; k++) {
        let a = (f32(k) + 0.6 * fract(seed * f32(k * 7 + 3))) * 1.0471976 + seed * 6.0;
        let len = 0.55 + 0.4 * fract(seed * f32(k * 11 + 5));
        let kink = a + 0.5 * (fract(seed * f32(k * 13 + 1)) - 0.5);
        let mid = vec2f(cos(kink), sin(kink)) * len * 0.5;
        let tip = vec2f(cos(a), sin(a)) * len;
        let width = 0.05 * (1.0 - 0.6 * clamp(length(q) / len, 0.0, 1.0));
        d = min(d, min(sdSeg(q, vec2f(0.0), mid), sdSeg(q, mid, tip)) - width);
      }
      s.d = d * m;
    }
    case P_SCORCH { // scorched paper: a burnt patch in the instance's colour with a charred, ragged rim
      let ang = atan2(q.y, q.x);
      let r = 0.78 + 0.18 * vnoise(vec2f(ang * 1.8 + 5.0, seed * 50.0));
      let e = length(q) - r;
      s.d = e * m;
      s.ink = 0.85 * smoothstep(-0.22, -0.04, e);
    }
    case P_FLAME { // a paper flame: a teardrop pointing up, with a pale core
      let t = clamp((0.4 - q.y) / 1.35, 0.0, 1.0);
      s.d = (sdSeg(q, vec2f(0.0, 0.4), vec2f(0.0, -0.95)) - mix(0.55, 0.03, t)) * m;
      s.light = 0.75 * dab(length((q - vec2f(0.0, 0.42)) / vec2f(0.7, 1.0)) - 0.24);
    }
    case P_PEBBLE { // a paper pebble
      let ang = atan2(q.y, q.x);
      let r = 0.86 + 0.1 * vnoise(vec2f(ang * 1.5, seed * 40.0));
      s.d = (length(q) - r) * m;
    }
    case P_TUFT { // grass cut from paper: three blades from a common base
      let a = sdSeg(q, vec2f(-0.3, 0.95), vec2f(-0.72, -0.25)) - mix(0.24, 0.05, clamp((0.95 - q.y) / 1.2, 0.0, 1.0));
      let b = sdSeg(q, vec2f(0.0, 0.95), vec2f(0.05, -0.85)) - mix(0.27, 0.05, clamp((0.95 - q.y) / 1.8, 0.0, 1.0));
      let c = sdSeg(q, vec2f(0.3, 0.95), vec2f(0.78, -0.4)) - mix(0.24, 0.05, clamp((0.95 - q.y) / 1.35, 0.0, 1.0));
      s.d = min(a, min(b, c)) * m;
    }
    case P_SHARD { // an ice shard: a tall point
      let ax = abs(q.x);
      let n = normalize(vec2f(1.92, -0.7));   // outward normal of the side from the tip (0, -1) to (0.7, 0.92)
      s.d = max(q.y - 0.92, dot(vec2f(ax, q.y + 1.0), n)) * m;
      s.light = 0.55 * dab(sdSeg(q, vec2f(-0.12, 0.6), vec2f(-0.04, -0.55)) - 0.07);
    }
    // Comic hit effects (core/src/comic.rs). Each drawing has its own seed, so each looks a little different.
    case P_BURST { // an impact star cut from plain paper; seed: spikes + variant (0..1)
      let n = max(floor(seed), 5.0);
      let v = fract(seed);
      let ang = atan2(q.y, q.x) + 3.14159265;
      let f = ang / 6.2831853 * n;
      let edge = abs(fract(f) * 2.0 - 1.0);   // 1 at a spike's tip, 0 between two
      let tip = 0.72 + 0.28 * hash21(vec2f(round(f) % n, v * 61.0));
      let r = mix(0.46, tip, pow(edge, 1.6));
      s.d = (length(q) - r) * m * 0.75;
    }
    case P_TOUCH, P_TOUCH_CUT { // touch marks round a contact; their shape is G.touch_a and G.touch_b
      // Strokes are never thinner than 1.5 pixels, so small marks still read.
      s.d = touchMarks(q, seed) * m - max(G.touch_a.x, 1.5 * G.px);
    }
    case P_GROUND_SHADOW { // soft ground shadow
      s.d = (length(q) - 0.6) * m;
    }
    default { // 0: ellipse
      s.d = (length(q) - 0.95) * m;
    }
  }
  return s;
}

// Ground warning for an enemy attack (parts P_WARN_CIRCLE to P_WARN_RING: circle, arc, line, ring), as an ink wash: a rough outline
// of the whole hit area, a faint tint inside, and a darker fill growing from the attacker as `prog` goes 0 to 1.
// `seed` holds an arc's half angle over pi, or a ring's inner radius over its outer one.
fn warnAlpha(part: i32, p: vec2f, h: vec2f, seed: f32, prog: f32) -> f32 {
  let r = length(p);
  var d = 1e3;      // signed distance to the area's edge, world units
  var grown = 0.0;  // 1 inside the part already filled
  if (part == P_WARN_CIRCLE) {
    d = r - h.x;
    grown = step(r, prog * h.x);
  } else if (part == P_WARN_ARC) {
    let half = seed * 3.14159265;
    let ang = abs(atan2(p.y, p.x));
    d = max(r - h.x, (ang - half) * max(r, 1.0));
    grown = step(r, prog * h.x);
  } else if (part == P_WARN_LINE) {
    d = sdBox(p, h);
    grown = step(p.x, -h.x + 2.0 * h.x * prog);
  } else {
    let inner = seed * h.x;
    d = max(r - h.x, inner - r);
    grown = step(r, inner + (h.x - inner) * prog);
  }
  let inside = smoothstep(1.0, -1.0, d);
  let edge = smoothstep(2.2, 0.6, abs(d + 1.2));
  return max(edge * 0.9, inside * (0.16 + 0.5 * grown));
}


struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) p: vec2f,                         // part space (x right, y down), mirrored by facing
  @location(1) @interpolate(flat) half: vec2f,
  @location(2) @interpolate(flat) misc: vec4f,   // what the layer draws (K_SHEET to K_DRAWING), part, flash, seed
  @location(3) @interpolate(flat) color: vec4f,
  @location(4) side: vec2f,                      // facing (> 0 the front shows), brightness from the light
  @location(5) under: vec2f,                     // for a shadow: the sheet's own part-space point over this pixel
  @location(6) depth: f32,                       // towards the camera from the puppet's ground point, in its heights
};

// Turn by `t` about the vertical axis, then lean by `l` about the horizontal one. core/src/defs.rs `orient`
// does the same for placing parts.
fn orient(v: vec3f, t: f32, l: f32) -> vec3f {
  let ct = cos(t);
  let st = sin(t);
  let a = vec3f(v.x * ct + v.z * st, v.y, -v.x * st + v.z * ct);
  let cl = cos(l);
  let sl = sin(l);
  return vec3f(a.x, a.y * cl - a.z * sl, a.y * sl + a.z * cl);
}

fn project(v: vec3f) -> vec2f { return vec2f(v.x, v.y + v.z * PITCH); }

// A point of the sheet, from its flat local position: bent along its height by `bend` (radians from the middle
// to the top and bottom edges of the quad), then turned in its plane by `rot`, then oriented in 3D.
fn sheetPoint(l: vec2f, top: f32, bend: f32, rot: f32, t: f32, lean: f32) -> vec3f {
  var b = vec3f(l, 0.0);
  if (abs(bend) > 1e-4) {
    let th = bend * l.y / top;
    b = vec3f(l.x, sin(th) / bend * top, (1.0 - cos(th)) / bend * top);
  }
  let cs = cos(rot);
  let sn = sin(rot);
  return orient(vec3f(b.x * cs - b.y * sn, b.x * sn + b.y * cs, b.z), t, lean);
}

fn sheetNormal(l: vec2f, top: f32, bend: f32, rot: f32, t: f32, lean: f32) -> vec3f {
  let th = bend * l.y / top;
  let n = vec3f(0.0, -sin(th), cos(th));
  let cs = cos(rot);
  let sn = sin(rot);
  return orient(vec3f(-n.y * sn, n.y * cs, n.z), t, lean);
}

// Each instance draws its ground shadow (the first SHEET_VERTS vertices), then EDGE_LAYERS copies of the sheet set
// back by the paper's thickness, then the sheet, each cut into STRIPS strips across its height. a: x, y, half width (negative mirrors), half height. b: rot, part, flash, seed.
// c: colour. d: turn, lean, lift, bend. e: the part's centre towards the camera from its puppet's ground point,
// and the puppet's height, both in world units.
@vertex
fn vs(@builtin(vertex_index) vi: u32,
      @builtin(instance_index) ii: u32,
      @location(0) a: vec4f,
      @location(1) b: vec4f,
      @location(2) c: vec4f,
      @location(3) d: vec4f,
      @location(4) e: vec2f) -> VOut {
  var corners = array<vec2f, 6>(
    vec2f(-1.0, 0.0), vec2f(1.0, 0.0), vec2f(-1.0, 1.0),
    vec2f(-1.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0));
  let layer = vi / SHEET_VERTS;
  let raw = i32(b.y + 0.5);
  let slot = raw % RECTS;
  let flag = (raw / RECTS) % FLAGS;
  let ranked = raw / (RECTS * FLAGS);
  let is_shadow = layer == 0u;
  let is_edge = layer >= 1u && layer <= EDGE_LAYERS;
  let k = vi % SHEET_VERTS;
  let corner = corners[k % 6u];
  let strip = f32(k / 6u);
  let half = abs(a.zw);
  let flip = select(1.0, -1.0, a.z < 0.0);
  let ext = half + vec2f(PAD);
  let l = vec2f(corner.x, -1.0 + 2.0 * (strip + corner.y) / f32(STRIPS)) * ext;
  let turn = d.x;
  let lean = d.y;
  let lift = d.z;
  let bend = d.w;
  var w3 = sheetPoint(l, ext.y, bend, b.x, turn, lean);
  let n = sheetNormal(l, ext.y, bend, b.x, turn, lean);
  let facing = dot(n, VIEW_DIR);
  if (is_edge) {
    // Set back from the camera along the sheet's normal, a share of the thickness per layer.
    w3 -= n * sign(facing + 1e-6) * G.thick * f32(layer) / f32(EDGE_LAYERS);
  }
  var w = a.xy + project(w3);
  // Brightness from the light, measured against a sheet standing flat to the camera, which keeps today's look.
  let lit = dot(n * sign(facing + 1e-6), LIGHT_DIR) / LIGHT_DIR.z;
  let shade = 1.0 - SHADE * clamp(1.0 - lit, 0.0, 1.0);

  var o: VOut;
  o.p = vec2f(l.x * flip, l.y);
  o.under = vec2f(1e4);
  if (is_shadow) {
    // The shadow is the sheet's outline moved to the ground and over by the shadow offset. It also carries the
    // part-space point of the sheet above each pixel, so a see-through sheet does not show its own shadow.
    let delta = G.shadow + vec2f(0.0, lift);
    w += G.shadow;
    // The strip is flat, so local to screen is linear across it: invert it to find the point under the sheet.
    let top = ext.y;
    let y0 = -1.0 + 2.0 * strip / f32(STRIPS);
    let y1 = y0 + 2.0 / f32(STRIPS);
    let e0 = project(sheetPoint(vec2f(0.0, y0 * top), top, bend, b.x, turn, lean));
    let ex = project(sheetPoint(vec2f(1.0, y0 * top), top, bend, b.x, turn, lean)) - e0;
    let ey = (project(sheetPoint(vec2f(0.0, y1 * top), top, bend, b.x, turn, lean)) - e0) / ((y1 - y0) * top);
    let det = ex.x * ey.y - ex.y * ey.x;
    if (abs(det) > 1e-4) {
      let dl = vec2f(delta.x * ey.y - delta.y * ey.x, ex.x * delta.y - ex.y * delta.x) / det;
      o.under = vec2f((l.x + dl.x) * flip, l.y + dl.y);
    }
    // Flat parts cast no shadow, and a jointed puppet's pieces cast theirs from their shadow-only copies.
    let casts = flag == 0 || flag == SHADOW_ONLY || flag == SHADOW_SOFT || flag == SHADOW_MASK;
    if (isFlat(slot % PART_SLOTS) || !casts) { w = vec2f(1e6); }
  } else {
    w.y -= lift;
    // Flat ink has no thickness, and a thickness of zero draws no edge.
    if (is_edge && (G.thick <= 0.0 || isFlat(slot % PART_SLOTS))) { w = vec2f(1e6); }
    // Which of the two a flag draws: the paper's edge, the sheet, both or neither.
    let edged = flag == 0 || flag == NO_SHADOW || flag == EDGE_ONLY;
    let sheeted = flag == 0 || flag == NO_SHADOW || flag == NO_SHADOW_NO_EDGE || flag == SHEET_MASK ||
        flag == PAPER_ONLY || flag == NO_MARGIN;
    if (select(!sheeted, !edged, is_edge)) { w = vec2f(1e6); }
  }
  let ndc = (w - G.cam) / (G.view * 0.5);
  // Its step in the depth buffer (see DEPTH_STEPS): its place in the drawing order, moved by its rank.
  let step = f32(i32(ii) + select(0, ranked - RANK_ZERO, ranked > 0));
  o.pos = vec4f(ndc.x, -ndc.y, 1.0 - (step + 1.0) / DEPTH_STEPS, 1.0);
  o.half = half;
  // What the layer draws. Of a see-through puppet's pieces only the masks have a flag of their own: its paper
  // edges and its pieces are told by their rank.
  var kind = K_SHEET;
  if (is_shadow) {
    kind = K_SHADOW;
    if (flag == SHADOW_ONLY) { kind = K_SHADOW_WHOLE; }
    if (flag == SHADOW_SOFT) { kind = K_SHADOW_SOFT; }
    if (flag == SHADOW_MASK) { kind = K_SHADOW_MASK; }
  } else if (is_edge) {
    kind = select(K_EDGE, K_EDGE_ONCE, ranked > 0);
  } else {
    if (ranked > 0) { kind = K_SHEET_ONCE; }
    if (flag == SHEET_MASK) { kind = K_SHEET_MASK; }
    if (flag == PAPER_ONLY) { kind = K_PAPER; }
    if (flag == NO_MARGIN) { kind = K_DRAWING; }
  }
  o.misc = vec4f(f32(kind), f32(slot), b.zw);
  o.color = c;
  o.side = vec2f(facing, shade);
  // Depth in puppet heights; a part outside any puppet (reach 0) stays at zero and never fades.
  o.depth = select(0.0, (e.x + w3.z) / max(e.y, 1e-3), e.y > 0.0);
  return o;
}

fn img(rect: vec4f, q: vec2f) -> vec4f {
  let inside = step(0.0, q.x) * step(q.x, 1.0) * step(0.0, q.y) * step(q.y, 1.0);
  let t = textureSampleLevel(atlas, samp, rect.xy + clamp(q, vec2f(0.0), vec2f(1.0)) * vec2f(rect.z, abs(rect.w)), 0.0);
  return t * inside;
}

// The pixel's footprint in a part's own space: how far `VOut.p` moves from one pixel to the next, across the
// screen and down it. The flat game's fragment shader sets it. The 3D scene views leave it at zero, which reads
// as a part that is not squashed.
var<private> FOOT: mat2x2f;
// How much longer than wide a pixel's footprint on an image must be before the image is read more than once.
const WIDE_FROM = 1.1;

// A jointed puppet's piece (a rimmed image) read over the pixel's whole footprint where the piece is drawn
// squashed. A clip flattens a corpse to half its height or less and the game then tips its sheet, so one read a
// pixel steps over several texels down the image, and a line that lies nearly level comes out as a row of dashes.
// The four reads spread along the footprint's long side by as much as it is longer than its short one: a piece
// that is not squashed is read once, exactly as before, and a squashed one keeps its thin lines whole, as a
// scaled-down picture does.
fn imgWide(rect: vec4f, q: vec2f, h: vec2f) -> vec4f {
  let texels = vec2f(rect.z, abs(rect.w)) * vec2f(textureDimensions(atlas));
  let k = texels / (2.0 * h);
  let u = FOOT[0] * k;
  let v = FOOT[1] * k;
  // The footprint is the ellipse the two steps span: its long and short sides, in texels, and the long one's
  // direction.
  let a = u.x * u.x + v.x * v.x;
  let b = u.x * u.y + v.x * v.y;
  let c = u.y * u.y + v.y * v.y;
  let mid = 0.5 * (a + c);
  let rad = sqrt(0.25 * (a - c) * (a - c) + b * b);
  let major = sqrt(mid + rad);
  let minor = sqrt(max(mid - rad, 0.0));
  let spread = major - WIDE_FROM * minor;
  if (spread <= 0.0) { return img(rect, q); }
  var dir = vec2f(b, mid + rad - a);
  if (dot(dir, dir) < 1e-12 * (a + c) * (a + c)) { dir = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), a >= c); }
  let along = normalize(dir) * spread / texels;
  return 0.25 * (img(rect, q - 0.375 * along) + img(rect, q - 0.125 * along) +
      img(rect, q + 0.125 * along) + img(rect, q + 0.375 * along));
}

// A rect with a negative height holds an image with its paper margin drawn in, in a marker colour (RIM, which
// src/characters.js paints it with). A piece of a jointed puppet whose seams are joined is baked like this, so the
// margin follows the drawing's own outline and stops at the cuts between pieces. A colour rather than a level of
// alpha, because a cut's soft edge has every level of alpha and must not read as margin.
fn rimmed(rect: vec4f) -> bool { return rect.w < 0.0; }
const RIM = vec3f(1.0, 0.992, 0.0);
// How much of a rimmed image's texel is margin: the marker is the only colour with red and no blue (paper and
// ink have 0.035 more red than blue).
fn rimOf(t: vec4f) -> f32 { return clamp((t.r - t.b - 0.035 * t.a) / 0.965, 0.0, t.a); }
// The texel with its margin taken out: the drawing's colour and cover. The colour is divided by the cover, so the
// edge of a cut keeps the paper's colour instead of darkening towards the clear texels beside it; the pieces lie
// on each other, where a darker edge would draw the cut. (That is exact because the bake cuts hard: no texel of
// a cut is part clear.)
fn rimless(t: vec4f) -> vec4f {
  let m = rimOf(t);
  let a = t.a - m;
  return vec4f(min((t.rgb - m * RIM) / max(a, 0.004), vec3f(1.0)), a);
}

// How much of a jointed piece's image casts a ground shadow, where the shadows are not drawn once a pixel (the 3D
// scene views; the flat game ranks them, see DEPTH_STEPS). Pieces overlap, and each casts its own see-through
// shadow, so paper that only lies under or over another piece (a tab at a pin, the body's paper behind a face) must
// cast none, or the overlap would be darker. The bake (src/characters.js) marks that paper with an alpha of 254 of
// 255: opaque to everything else, and clear here. The mark is read from the texels themselves, before they are
// blended: between two texels every level of alpha turns up, and 254 among them. A texel that is part clear is the
// soft edge of the margin or of marked paper (a piece's own paper always meets its margin or a hard cut), so it casts
// none either.
fn ownTexel(at: vec2i) -> f32 {
  let t = textureLoad(atlas, at, 0);
  return select(0.0, max(t.a - rimOf(t), 0.0), t.a * 255.0 > 254.5);
}
fn ownCover(rect: vec4f, q: vec2f) -> f32 {
  if (any(q < vec2f(0.0)) || any(q > vec2f(1.0))) { return 0.0; }
  let at = (rect.xy + q * vec2f(rect.z, abs(rect.w))) * vec2f(textureDimensions(atlas)) - 0.5;
  let i = vec2i(floor(at));
  let f = at - floor(at);
  return mix(
    mix(ownTexel(i), ownTexel(i + vec2i(1, 0)), f.x),
    mix(ownTexel(i + vec2i(0, 1)), ownTexel(i + vec2i(1, 1)), f.x),
    f.y);
}

// How much of a cutout part's paper, its shape and white margin, covers part-space point p.
fn paperCover(slot: i32, part: i32, p: vec2f, h: vec2f, seed: f32) -> f32 {
  let rect = P.uv[clamp(slot, 0, RECTS - 1)];
  if (rect.z > 0.0) {
    let q = p / h * 0.5 + 0.5;
    if (rimmed(rect)) { return imgWide(rect, q, h).a; }
    let r = G.margin / (2.0 * h);
    var mx = img(rect, q).a;
    for (var k = 0; k < 8; k++) {
      let ang = f32(k) * 0.7853982;
      mx = max(mx, img(rect, q + vec2f(cos(ang), sin(ang)) * r).a);
    }
    return mx;
  }
  return smoothstep(G.px, -G.px, shape(part, p, h, seed).d - G.margin);
}

fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.299, 0.587, 0.114)); }

struct FOut {
  @location(0) color: vec4f,
  @builtin(frag_depth) depth: f32,
};

@fragment
fn fs(i: VOut) -> FOut {
  FOOT = mat2x2f(dpdx(i.p), dpdy(i.p));
  // The depth is one value for the whole instance (see DEPTH_STEPS), written back exactly: the same instance
  // must always draw over itself, and what is left of interpolating it across a triangle must not decide that.
  return FOut(paperColor(i), round(i.pos.z * DEPTH_STEPS) / DEPTH_STEPS);
}

// The colour of one pixel of a paper part. Its own function so the 3D scene views (src/scenes/, #71) can draw the
// same paper from their own vertex shaders.
fn paperColor(i: VOut) -> vec4f {
  let slot = i32(i.misc.y + 0.5) % RECTS;
  let part = slot % PART_SLOTS;
  let seed = i.misc.w;
  let flash = i.misc.z;
  let h = i.half;
  let aa = G.px;
  let rect = P.uv[clamp(slot, 0, RECTS - 1)];

  let kind = i32(i.misc.x + 0.5);

  if (kind == K_EDGE || kind == K_EDGE_ONCE) {
    // The paper's edge: the sheet's outline, in the cut edge's colour, shaded and faded like the sheet.
    var cover = paperCover(slot, part, i.p, h, seed);
    if (kind == K_EDGE_ONCE) {
      // One of a see-through puppet's edges a pixel (see DEPTH_STEPS), so each takes a pixel whole or leaves it
      // to the next: a soft rim that took it would leave a pale line there.
      if (cover < 0.5) { discard; }
      cover = 1.0;
    }
    cover *= i.color.a;
    if (cover < 0.004) { discard; }
    var e = EDGE * i.side.y;
    e = mix(e, mix(GROUND, DEPTH_SHADE, G.fade_tone), G.fade * pow(clamp(-i.depth / G.fade_dist, 0.0, 1.0), G.fade_curve));
    return vec4f(e, cover);
  }

  if (kind == K_SHADOW || kind == K_SHADOW_WHOLE || kind == K_SHADOW_SOFT || kind == K_SHADOW_MASK) {
    // The ground shadow, drawn before the sheet. The sheet covers it where it is opaque; where the sheet is
    // see-through (a flickering player), take out the part the sheet's paper would have covered.
    // A jointed puppet's shadows in the flat game: each pixel takes one of them (see DEPTH_STEPS).
    let once = kind != K_SHADOW;
    var sh = 0.0;
    if (rect.z > 0.0) {
      // The pieces of a jointed puppet carry their margin, which casts no shadow, as no part's margin does. Drawn
      // once a pixel, all of a piece's paper casts one; otherwise only the paper marked as its own (ownCover).
      let q = i.p / h * 0.5 + 0.5;
      if (!rimmed(rect)) { sh = img(rect, q).a; }
      else if (once) { sh = rimless(img(rect, q)).a; }
      else { sh = ownCover(rect, q); }
    } else {
      sh = smoothstep(3.0, -3.0, shape(part, i.p, h, seed).d - G.margin);
    }
    if (once) {
      // First what the paper covers whole, from every part of the puppet, then the soft edges, which only reach
      // the pixels none of those took. An image's edge is a texel wide, and two pieces cut apart each have half
      // of the texels along their cut: drawn whole from the half way line, they leave no pale line between them.
      let whole = sh >= 0.5;
      if (whole != (kind != K_SHADOW_SOFT)) { discard; }
      // A part in front of the pieces draws its own shadow later, on them and on the ground: here it only takes
      // the ground, so that no other shadow of the puppet darkens it too.
      if (kind == K_SHADOW_MASK) { return vec4f(0.0); }
      if (whole && rect.z > 0.0) { sh = 1.0; }
    }
    sh *= G.shadow_a;
    if (i.color.a < 0.999 && sh > 0.004) {
      sh *= 1.0 - paperCover(slot, part, i.under, h, seed);
    }
    let a = sh * i.color.a;
    if (a < 0.004) { discard; }
    return vec4f(INK, a);
  }

  if (part >= P_WARN_CIRCLE && part <= P_WARN_RING) {
    let rough = vec2f(vnoise(i.p * 0.06 + seed * 4.0), vnoise(i.p * 0.06 + 17.0)) - 0.5;
    let a = warnAlpha(part, i.p + rough * 3.0, h, seed, flash) * i.color.a;
    if (a < 0.004) { discard; }
    let grain = vnoise(i.p * 0.4 + 3.0);
    return vec4f(i.color.rgb, a * (0.8 + 0.2 * grain));
  }
  let flat_part = isFlat(part);

  // Flat ink and washes get a fixed rough edge from their seed.
  var p = i.p;
  if (flat_part) {
    let bo = vec2f(seed * 17.0, seed * 5.0);
    p += vec2f(vnoise(i.p * 0.09 + bo), vnoise(i.p * 0.09 + bo + 31.7)) - 0.5;
  }
  let grain = vnoise(i.p * 1.3 + seed * 9.0) * 0.6 + vnoise(i.p * 0.35 + seed * 3.0) * 0.4;

  var fill = 0.0;     // coverage of the coloured shape
  var margin = 0.0;   // coverage including the white margin
  var ink = 0.0;      // how much of the front is ink, for the back to show through
  var col = i.color.rgb;
  var share = -1.0;   // the coloured shape's share of the cover, when it is not `fill` itself

  if (rect.z > 0.0) {
    // Image override from the atlas.
    let q = p / h * 0.5 + 0.5;
    var t: vec4f;
    if (rimmed(rect)) { t = rimless(imgWide(rect, q, h)); } else { t = img(rect, q); }
    fill = t.a;
    // A dyed image (the ooze) is coloured in: its white shows the part's colour, its ink stays ink.
    col = select(t.rgb, t.rgb * i.color.rgb, isDyed(part));
    if (!flat_part) {
      margin = paperCover(slot, part, p, h, seed);
      ink = smoothstep(0.3, 0.12, luma(t.rgb)) * fill;
      // A rimmed image's margin is its own texels, so along a cut, where the cover thins and no margin is drawn,
      // the drawing's share of what is covered stays whole.
      if (rimmed(rect)) { share = clamp(fill / max(margin, 0.004), 0.0, 1.0); }
    }
  } else {
    let s = shape(part, p, h, seed);
    if (part == P_GROUND_SHADOW) {
      fill = smoothstep(0.4 * min(h.x, h.y), -0.3 * min(h.x, h.y), s.d);
    } else {
      fill = smoothstep(aa, -aa, s.d);
    }
    if (!flat_part) {
      margin = smoothstep(aa, -aa, s.d - G.margin);
      let outline = smoothstep(-3.2, -1.2, s.d) * select(0.7, 0.15, isTinted(part));
      col = col * (0.9 + 0.2 * grain);
      col = mix(col, INK, outline);   // ink outline
      col = mix(col, PAPER, s.light);
      col = mix(col, INK, s.ink);
      ink = max(outline, s.ink) * fill;
    } else {
      col = col * (0.92 + 0.16 * grain);
      col = mix(col, INK, s.ink);   // a flat part's own ink, such as a scorch's charred rim
    }
  }

  if (flat_part) {
    col = mix(col, vec3f(1.0), flash * 0.85);
    let a = fill * i.color.a * (0.8 + 0.2 * grain);
    if (a < 0.004) { discard; }
    return vec4f(col, a);
  }

  // White paper, or for a tinted part (a chip of the ground) paper of its own colour, front margin and back alike.
  let paper = select(PAPER, i.color.rgb, isTinted(part)) * (0.95 + 0.07 * grain);
  // What the sheet covers, and the drawing's share of that. The pieces of a puppet whose seams are joined are one
  // sheet with one margin, round the whole drawing: all their paper is drawn first (K_PAPER: all a piece covers,
  // as plain paper) and their drawings over it (K_DRAWING: without the margin), so no piece's margin lies on
  // another piece's drawing.
  var cover = margin;
  var drawn = select(fill, share, share >= 0.0);
  if (kind == K_PAPER) { drawn = 0.0; }
  if (kind == K_DRAWING) {
    cover = fill;
    drawn = 1.0;
  }
  var rgb = mix(paper, mix(col, vec3f(1.0), flash * 0.85), drawn);
  if (i.side.x < 0.0) {
    // The back: plain paper, with the front's ink showing through. The sheet is seen from behind, so it shows
    // mirrored without flipping anything here.
    let shows = select(1.0, 0.0, kind == K_PAPER);
    rgb = mix(paper, INK, SHOW_THROUGH * ink * shows);
    rgb = mix(rgb, vec3f(1.0), flash * 0.85 * fill * shows);
  }
  rgb *= i.side.y;
  // Paper further from the camera than its puppet's ground point shifts towards the depth tone, so a sheet lying back
  // or leaning away reads as going into the distance, not as squashed. At rest every part is at depth zero.
  let far = mix(GROUND, DEPTH_SHADE, G.fade_tone);
  rgb = mix(rgb, far, G.fade * pow(clamp(-i.depth / G.fade_dist, 0.0, 1.0), G.fade_curve));
  if (kind == K_SHEET_MASK) {
    // A see-through puppet's piece, before any piece is drawn: it takes the pixels its paper covers and shows
    // nothing (see DEPTH_STEPS).
    if (cover < 0.5) { discard; }
    return vec4f(0.0);
  }
  // Then the piece itself. Where it took the pixel it is drawn whole, so two pieces that meet along a cut, each
  // with half of the texels there, leave no pale line between them.
  if (kind == K_SHEET_ONCE && cover >= 0.5) { cover = 1.0; }
  if (cover < 0.004) { discard; }
  return vec4f(rgb, cover * i.color.a);
}

// ---------------------------------------------------------------- background

@vertex
fn vs_bg(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  var tri = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(tri[vi], 0.0, 1.0);
}

@fragment
fn fs_bg(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy / G.res;
  let w = G.cam + (uv - 0.5) * G.view;
  var col = vec3f(0.925, 0.885, 0.79);
  // Age stains.
  col = mix(col, vec3f(0.86, 0.79, 0.66), smoothstep(0.35, 0.8, fbm(w * 0.0035)));
  // Faint jade ink wash, so the ground has landmarks.
  col = mix(col, vec3f(0.62, 0.71, 0.64), 0.35 * smoothstep(0.55, 0.75, fbm(w * 0.0016 + vec2f(7.3, 2.1))));
  // Paper fibres.
  col *= 0.97 + 0.04 * vnoise(w * vec2f(0.9, 0.12)) + 0.03 * vnoise(w * 1.7);
  // Vignette, like a lamp over the desk.
  let v = length(uv - 0.5) * 1.3;
  col *= 1.0 - 0.3 * v * v * v;
  return vec4f(col, 1.0);
}
