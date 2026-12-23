//! Jade Reaper simulation core.
//!
//! Compiled to `wasm32-unknown-unknown` with no dependencies and no bindgen.
//! The host (JavaScript) calls the `jr_*` functions below and reads three
//! buffers straight out of linear memory each frame:
//!
//! - instances: `jr_instance_count()` x `defs::INST_FLOATS` (16) floats, uploaded to the GPU as is
//! - state: `STATE_FLOATS` floats for the HUD (layout in `Game::write_state`)
//! - anims: `jr_anim_count()` x `anim::ANIM_FLOATS` floats, each character's animation state (layout in `anim.rs`)
//! - events: `jr_event_count()` x 4 floats `[type, x, y, value]` for sound

pub mod anim;
pub mod bones;
pub mod boss;
pub mod bot;
pub mod cards;
pub mod comic;
#[rustfmt::skip] // written by tools/content.mjs, which owns its layout
pub mod content;
pub mod defs;
pub mod dragon;
pub mod draw;
pub mod elements;
pub mod enemy;
pub mod gallery;
pub mod game;
pub mod geom;
pub mod moves;
pub mod paper;
pub mod player;
pub mod poison;
pub mod reactions;
pub mod rigs;
pub mod rooms;
pub mod skills;
pub mod stage;
pub mod twist;

use game::Game;

static mut GAME: Option<Game> = None;

fn g() -> &'static mut Game {
    // Single-threaded wasm: there is only ever one caller.
    unsafe { (*core::ptr::addr_of_mut!(GAME)).get_or_insert_with(|| Game::new(1)) }
}

/// Reset to the idle scene shown behind the title screen.
#[no_mangle]
pub extern "C" fn jr_reset(seed: u32) {
    let (w, h) = (g().view_w, g().view_h);
    let (boil, scale, waddle, calm, spin, sheet, tune) = (
        g().boil,
        g().draw_scale,
        g().waddle,
        g().reduce_motion,
        g().debug_spin,
        g().sheet_pose,
        g().spin_tune,
    );
    let comic = g().comic_tune;
    let cull = g().cull;
    let skeletons = core::mem::replace(&mut g().skeletons, core::array::from_fn(|_| None));
    let (preview, still) = (g().rig_preview, g().rig_still);
    *g() = Game::new(seed);
    g().cull = cull;
    g().skeletons = skeletons;
    g().rig_preview = preview;
    g().rig_still = still;
    g().set_view(w, h);
    g().boil = boil;
    g().draw_scale = scale;
    g().waddle = waddle;
    g().reduce_motion = calm;
    g().debug_spin = spin;
    g().sheet_pose = sheet;
    g().spin_tune = tune;
    g().comic_tune = comic;
}

/// Start a new run.
#[no_mangle]
pub extern "C" fn jr_start(seed: u32) {
    jr_reset(seed);
    g().running = true;
    g().enter_room(0);
}

/// Jump to a room of the run, for the ?debug panel and scripted checks.
#[no_mangle]
pub extern "C" fn jr_enter_room(room: u32) {
    g().enter_room((room as usize).min(defs::N_ROOMS - 1));
}

/// The sound gallery's stage (`stage.rs`): reset, then an empty scene in the first room with no waves.
#[no_mangle]
pub extern "C" fn jr_stage_begin(seed: u32) {
    jr_reset(seed);
    g().stage_begin();
}

/// Put an enemy of `kind` at `(dx, dy)` from the player; `hp` above 0 replaces its health, and a `calm` one never
/// attacks. Returns its index, or -1.
#[no_mangle]
pub extern "C" fn jr_stage_enemy(kind: u32, dx: f32, dy: f32, hp: f32, calm: u32) -> i32 {
    g().stage_enemy(kind.min(255) as u8, dx, dy, hp, calm != 0)
}

/// Set the player's health in a stage scene.
#[no_mangle]
pub extern "C" fn jr_stage_player_hp(hp: f32) {
    g().stage_player_hp(hp);
}

/// Put a poison puddle at `(dx, dy)` from the player in a stage scene.
#[no_mangle]
pub extern "C" fn jr_stage_puddle(dx: f32, dy: f32) {
    g().stage_puddle(dx, dy);
}

/// Visible area in world units (full width and height).
#[no_mangle]
pub extern "C" fn jr_set_view(w: f32, h: f32) {
    g().set_view(w * 0.5, h * 0.5);
}

/// Reduce motion: turns off camera shake and hit-stop.
#[no_mangle]
pub extern "C" fn jr_set_reduce_motion(on: u32) {
    g().reduce_motion = on != 0;
}

/// Line boil of the traced characters: poses per second, and poses per part (1 to 8).
#[no_mangle]
pub extern "C" fn jr_set_boil(fps: f32, poses: u32) {
    g().set_boil(fps, poses);
}

/// Line boil of one part id, after `jr_set_boil`: each traced character boils at its own rate and pose count.
#[no_mangle]
pub extern "C" fn jr_set_part_boil(part: u32, fps: f32, poses: u32) {
    g().set_part_boil(part, fps, poses);
}

/// The ?debug toggle: spin every puppet in 3D (turn, lean, lift and bend), to show the renderer's sheets work.
/// Drawing only.
#[no_mangle]
pub extern "C" fn jr_set_debug_spin(on: u32) {
    g().set_debug_spin(on != 0);
}

/// The ?debug pose sliders: set one of a rig's 3D pose numbers, `field` indexing `SHEET_KEYS`. Drawing only.
#[no_mangle]
pub extern "C" fn jr_set_pose(rig: u32, field: u32, value: f32) {
    g().set_pose(rig as usize, field as usize, value);
}

/// Tune the hit spin from ?debug: set the `field`th number of `twist::Tune` (in `twist::TUNE_KEYS` order). Unlike
/// the pose numbers this changes the run, since the spin decides how long a hit stops a character.
#[no_mangle]
pub extern "C" fn jr_set_spin(field: u32, value: f32) {
    if let Some(v) = g().spin_tune.field_mut(field as usize) {
        if value.is_finite() {
            *v = value;
        }
    }
}

/// Tune the comic hit effects from ?fx: set the `field`th number of `ComicTune` (in `ComicTune::KEYS` order).
/// Only the hit-stop numbers change the run.
#[no_mangle]
pub extern "C" fn jr_set_comic(field: u32, value: f32) {
    if let Some(v) = g().comic_tune.field_mut(field as usize) {
        if value.is_finite() {
            *v = value;
        }
    }
}

/// Start a rig's jointed puppet (`bones.rs`), replacing any it had: its bones stand in for the rig's part `host`,
/// it moves at `fps` poses a second (0: smoothly), keeps `flat` (0..1) of the rig's own whole-puppet poses, and its
/// pieces are `joined` into one sheet (1) or cut apart, each with its own paper edge (0).
/// Follow with `jr_rig_bone` for each bone, parents first, then `jr_rig_clip` and `jr_rig_key`. Drawing only.
#[no_mangle]
pub extern "C" fn jr_rig_begin(rig: u32, host: u32, fps: f32, flat: f32, joined: u32) {
    if let Some(s) = g().skeletons.get_mut(rig as usize) {
        *s = Some(bones::Skeleton {
            host: host as f32,
            fps: if fps.is_finite() { fps.max(0.0) } else { 0.0 },
            flat: if flat.is_finite() { flat } else { 0.0 },
            joined: joined != 0,
            ..Default::default()
        });
    }
}

/// Take a rig's jointed puppet away, so its own parts are drawn again.
#[no_mangle]
pub extern "C" fn jr_rig_clear(rig: u32) {
    if let Some(s) = g().skeletons.get_mut(rig as usize) {
        *s = None;
    }
}

/// Add a bone to the puppet `jr_rig_begin` started: its parent's index (-1 for none), the part id of its image,
/// its rest centre, half size and pivot in world units at drawn size 1 from the centre of the host part (for the
/// puppet facing right), its place in the stack (lower is further back), and whether it shows the paper's edge
/// (0 for a piece joined to the ones under it). Returns its index, or -1.
#[no_mangle]
pub extern "C" fn jr_rig_bone(
    rig: u32,
    parent: i32,
    part: u32,
    cx: f32,
    cy: f32,
    hw: f32,
    hh: f32,
    px: f32,
    py: f32,
    order: f32,
    edge: u32,
) -> i32 {
    let Some(Some(s)) = g().skeletons.get_mut(rig as usize) else {
        return -1;
    };
    let ok = [cx, cy, hw, hh, px, py, order]
        .iter()
        .all(|v| v.is_finite());
    if s.bones.len() >= bones::MAX_BONES || !ok || part as f32 >= defs::PART_SLOTS {
        return -1;
    }
    s.bones.push(bones::Bone {
        // A parent must come first; anything else pins the bone to nothing.
        parent: if parent >= 0 && (parent as usize) < s.bones.len() {
            parent
        } else {
            -1
        },
        part: part as f32,
        cx,
        cy,
        hw,
        hh,
        px,
        py,
        order,
        edge: edge != 0,
    });
    s.bones.len() as i32 - 1
}

/// Set a clip's length in seconds and whether it loops (`bones::C_*`), and drop its keys.
#[no_mangle]
pub extern "C" fn jr_rig_clip(rig: u32, clip: u32, len: f32, looped: u32) {
    let Some(Some(s)) = g().skeletons.get_mut(rig as usize) else {
        return;
    };
    if let Some(c) = s.clips.get_mut(clip as usize) {
        *c = bones::Clip {
            len: if len.is_finite() { len.max(0.0) } else { 0.0 },
            looped: looped != 0,
            ..Default::default()
        };
    }
}

/// Add a key to a bone in a clip, in time order: the time in seconds, the turn about the pivot in radians
/// (positive is clockwise on screen), the shift in world units at drawn size 1, the scale, and how it eases into
/// the next key (`bones::EASE_*`).
#[no_mangle]
pub extern "C" fn jr_rig_key(
    rig: u32,
    clip: u32,
    bone: u32,
    t: f32,
    rot: f32,
    x: f32,
    y: f32,
    sx: f32,
    sy: f32,
    ease: u32,
) {
    let Some(Some(s)) = g().skeletons.get_mut(rig as usize) else {
        return;
    };
    if ![t, rot, x, y, sx, sy].iter().all(|v| v.is_finite()) {
        return;
    }
    let Some(track) = s
        .clips
        .get_mut(clip as usize)
        .and_then(|c| c.tracks.get_mut(bone as usize))
    else {
        return;
    };
    let key = bones::Key {
        t,
        rot,
        x,
        y,
        sx,
        sy,
        ease: ease.min(255) as u8,
    };
    // Keep the keys in time order whatever order they arrive in.
    let at = track.iter().position(|k| k.t > t).unwrap_or(track.len());
    track.insert(at, key);
}

/// The rig editor's preview: every puppet of the rig holds `clip` at `t` seconds; a negative clip lets it follow
/// the game again. Drawing only.
#[no_mangle]
pub extern "C" fn jr_rig_preview(rig: u32, clip: i32, t: f32) {
    if let Some(p) = g().rig_preview.get_mut(rig as usize) {
        *p = if clip >= 0 && t.is_finite() {
            Some((clip as usize, t))
        } else {
            None
        };
    }
}

/// The rig editor's held view: every puppet of the rig stands still, with no whole-puppet pose (the walk's sway
/// and bob, an attack's lean) and no hover, so a clip held with `jr_rig_preview` is all that shapes it and the
/// picture is the same whenever it is taken. Drawing only.
#[no_mangle]
pub extern "C" fn jr_rig_still(rig: u32, on: u32) {
    if let Some(s) = g().rig_still.get_mut(rig as usize) {
        *s = on != 0;
    }
}

/// Pose a rig's jointed puppet in `clip` at `t` seconds, for the rig editor to draw from. Returns its number of
/// bones; `jr_rig_pose_ptr` then holds six floats for each (`bones::Affine`: a, b, c, d, tx, ty), the map from the
/// bone's rest place to its posed place.
#[no_mangle]
pub extern "C" fn jr_rig_pose(rig: u32, clip: u32, t: f32) -> u32 {
    let game = g();
    let Some(Some(s)) = game.skeletons.get(rig as usize) else {
        return 0;
    };
    let out = s.pose(clip as usize, if t.is_finite() { t } else { 0.0 });
    let n = s.bones.len() as u32;
    game.pose_out = out;
    n
}

#[no_mangle]
pub extern "C" fn jr_rig_pose_ptr() -> *const f32 {
    g().pose_out.as_ptr() as *const f32
}

/// The pose gallery: show every rig in every pose instead of the run (which is frozen while it shows), how far
/// through each pose (0..1), the hit's damage, and the direction skills aim and hits push (radians, 0 right,
/// positive down the screen). Drawing only.
#[no_mangle]
pub extern "C" fn jr_set_gallery(on: u32, progress: f32, damage: f32, angle: f32) {
    g().set_gallery(on != 0);
    g().gallery_view = gallery::GalleryView {
        progress: if progress.is_finite() { progress } else { 0.0 },
        damage: if damage.is_finite() { damage } else { 0.0 },
        angle: if angle.is_finite() { angle } else { 0.0 },
    };
}

/// How big a character is drawn: 0 is the player, 1 + kind an enemy kind (blot, wisp, brute, elite).
/// Only the drawing changes, not the hit area.
#[no_mangle]
pub extern "C" fn jr_set_draw_scale(who: u32, scale: f32) {
    g().set_draw_scale(who as usize, scale);
}

/// An enemy kind's waddle (blot, wisp, brute, elite): how far it tilts each way in radians, and how often it
/// changes pose per second.
#[no_mangle]
pub extern "C" fn jr_set_waddle(kind: u32, tilt: f32, rate: f32) {
    g().set_waddle(kind as usize, tilt, rate);
}

/// Input for the next steps: movement (each axis in -1..1), the aim point as an offset from the player in world
/// units (zero: skills aim the way it moves, or the way it last moved), and the held buttons (`B_*` bits: skill 1, 2, 3, roll).
#[no_mangle]
pub extern "C" fn jr_input(mx: f32, my: f32, aim_x: f32, aim_y: f32, buttons: u32) {
    g().input = game::Input {
        mx,
        my,
        ax: aim_x,
        ay: aim_y,
        buttons,
    };
}

/// Advance by a frame's time in seconds. The simulation runs in fixed 60 Hz steps (`game::STEP`) and carries
/// the remainder to the next call, so the same seed and inputs replay the same run.
#[no_mangle]
pub extern "C" fn jr_update(dt: f32) {
    g().update(dt);
}

/// Put a skill on each of the three skill buttons (ids from `SKILLS`). Unknown ids are ignored.
#[no_mangle]
pub extern "C" fn jr_set_loadout(a: u32, b: u32, c: u32) {
    for (slot, id) in [a, b, c].into_iter().enumerate() {
        if (id as usize) < skills::N_SKILLS {
            g().loadout[slot] = id as usize;
        }
    }
}

/// Offer the starting passive: three character cards. Call after `jr_start` and `jr_set_loadout`.
#[no_mangle]
pub extern "C" fn jr_offer_passive() {
    g().offer_passive();
}

/// Take one of the offered cards (0..2).
#[no_mangle]
pub extern "C" fn jr_choose(i: u32) {
    g().choose(i as usize);
}

/// A hash of the simulation state, for replay checks.
#[no_mangle]
pub extern "C" fn jr_state_hash() -> u32 {
    g().state_hash()
}

#[no_mangle]
pub extern "C" fn jr_instances_ptr() -> *const f32 {
    g().inst.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn jr_instance_count() -> u32 {
    g().inst.len() as u32
}

/// One note per instance, in the same order, for the 3D scene views: `defs::NOTE_FLOATS` floats each (`Note`).
#[no_mangle]
pub extern "C" fn jr_notes_ptr() -> *const f32 {
    g().notes.as_ptr() as *const f32
}

/// Keep `pad` more world units round the view when culling, for a 3D scene view that sees further than the flat
/// camera. 0 is the normal game. Drawing only.
#[no_mangle]
pub extern "C" fn jr_set_cull(pad: f32) {
    g().cull = if pad.is_finite() {
        pad.clamp(0.0, 4000.0)
    } else {
        0.0
    };
}

/// Lead the camera along (x, y) in place of the aim, for a 3D scene view: a direction whose length, at most 1,
/// is the share of the full lead. `on` 0 goes back to leading towards the aim, as the normal game does. Drawing
/// only.
#[no_mangle]
pub extern "C" fn jr_set_cam_lead(x: f32, y: f32, on: u32) {
    let len = (x * x + y * y).sqrt();
    g().cam_lead = if on == 0 || !len.is_finite() {
        None
    } else if len > 1.0 {
        Some((x / len, y / len))
    } else {
        Some((x, y))
    };
}

#[no_mangle]
pub extern "C" fn jr_state_ptr() -> *const f32 {
    g().state.as_ptr()
}

#[no_mangle]
pub extern "C" fn jr_anims_ptr() -> *const f32 {
    g().anims.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn jr_anim_count() -> u32 {
    g().anims.len() as u32
}

#[no_mangle]
pub extern "C" fn jr_events_ptr() -> *const f32 {
    g().events.as_ptr() as *const f32
}

#[no_mangle]
pub extern "C" fn jr_event_count() -> u32 {
    g().events.len() as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    use defs::*;

    #[test]
    fn long_run_does_not_panic() {
        let mut game = Game::new(7);
        game.set_view(640.0, 360.0);
        game.running = true;
        game.enter_room(0);
        let mut bot = bot::Bot::default();
        let mut rng = Rng(99);
        for frame in 0..(60 * 600) {
            game.input = bot.input(&game);
            // Now and then wander off at random, so odd positions are exercised too.
            if frame % 600 < 60 {
                game.input.mx = rng.range(-1.0, 1.0);
                game.input.my = rng.range(-1.0, 1.0);
            }
            game.update(1.0 / 60.0);
            assert!(game.inst.len() <= MAX_INST);
            if game.choosing {
                game.choose((rng.next_u32() % 3) as usize);
            }
            // Keep the run going so later rooms are exercised too.
            if game.over && !game.won {
                game.over = false;
                game.player.hp = game.player.max_hp;
            }
            for i in &game.inst {
                assert!(
                    i.x.is_finite() && i.y.is_finite() && i.hw.is_finite() && i.rot.is_finite()
                );
            }
        }
        assert!(
            game.rooms_cleared >= 2,
            "cleared {} rooms",
            game.rooms_cleared
        );
        assert!(game.kills > 10, "expected kills, got {}", game.kills);
    }

    #[test]
    fn boil_poses_differ_between_instances_and_stay_in_range() {
        let mut game = Game::new(5);
        game.set_view(640.0, 360.0);
        game.running = true;
        game.enter_room(0);
        for _ in 0..(60 * 30) {
            game.update(1.0 / 60.0);
            if game.choosing {
                game.choose(0);
            }
        }
        let poses = |g: &Game| {
            g.inst
                .iter()
                .map(|i| (i.part / PART_SLOTS).floor() as u32)
                .collect::<Vec<_>>()
        };
        let now = poses(&game);
        assert!(now.iter().all(|&p| p < MAX_POSES));
        let first = now[0];
        assert!(
            now.iter().any(|&p| p != first),
            "every instance shows the same pose"
        );
        for i in &game.inst {
            assert!(
                PARTS.contains(&(i.part % PART_SLOTS)),
                "part id {} lost its base id",
                i.part
            );
        }

        game.set_boil(4.0, 1);
        game.update(1.0 / 60.0);
        assert!(poses(&game).iter().all(|&p| p == 0));

        // One part on its own pose count: it stays under it, and the others keep theirs.
        let part = game.inst[0].part % PART_SLOTS;
        game.set_part_boil(part as u32, 12.0, 3);
        let mut seen = Vec::new();
        for _ in 0..60 {
            game.update(1.0 / 60.0);
            for i in &game.inst {
                let pose = (i.part / PART_SLOTS).floor() as u32;
                if i.part % PART_SLOTS == part {
                    assert!(pose < 3, "pose {pose} past the part's 3 poses");
                    seen.push(pose);
                } else {
                    assert_eq!(pose, 0, "another part left its single pose");
                }
            }
        }
        seen.sort_unstable();
        seen.dedup();
        assert_eq!(seen, [0, 1, 2], "the part should step through all 3 poses");
    }

    /// The 3D scene views (#71) read one note per instance, and widen the culling; neither may change the run.
    #[test]
    fn every_instance_has_a_note_and_the_cull_pad_changes_only_the_drawing() {
        let run = |cull: f32| {
            let mut game = Game::new(21);
            game.set_view(640.0, 360.0);
            game.cull = cull;
            game.running = true;
            game.enter_room(0);
            let mut bot = bot::Bot::default();
            for _ in 0..(60 * 20) {
                game.input = bot.input(&game);
                game.update(1.0 / 60.0);
                assert_eq!(game.notes.len(), game.inst.len());
                if game.choosing {
                    game.choose(0);
                }
            }
            game
        };
        let (flat, wide) = (run(0.0), run(1500.0));
        assert_eq!(flat.state_hash(), wide.state_hash());
        assert!(wide.inst.len() >= flat.inst.len());
        // The player's parts stand on the player's ground point and name its animation record.
        let p = &flat.player;
        let mine = flat
            .notes
            .iter()
            .filter(|n| n[2] == N_PUPPET && n[3] == 1.0)
            .collect::<Vec<_>>();
        assert!(!mine.is_empty());
        assert!(mine.iter().all(|n| n[0] == p.x && n[1] == p.y));
        // An unmarked instance's ground point is the bottom of its quad.
        let (i, n) = flat
            .inst
            .iter()
            .zip(&flat.notes)
            .find(|(_, n)| n[2] == N_AUTO)
            .unwrap();
        assert_eq!((n[0], n[1]), (i.x, i.y + i.hh));
    }

    #[test]
    fn draw_scale_changes_only_the_drawing() {
        let robe = |g: &Game| {
            *g.inst
                .iter()
                .find(|i| i.part % PART_SLOTS == P_PLAYER_BODY)
                .unwrap()
        };
        let mut game = Game::new(9);
        game.set_view(640.0, 360.0);
        game.update(1.0 / 60.0);
        let before = robe(&game);
        game.set_draw_scale(0, 2.0);
        game.update(0.0);
        let after = robe(&game);
        assert_eq!(after.hw.abs(), before.hw.abs() * 2.0);
        assert_eq!(after.hh, before.hh * 2.0);
        game.set_draw_scale(9, 2.0); // out of range is ignored
    }

    /// Play a scripted run: the same seed and inputs, fed through the given frame times.
    fn replay(seed: u32, frames: &[f32]) -> u32 {
        let mut game = Game::new(seed);
        game.set_view(640.0, 360.0);
        game.running = true;
        let mut t = 0.0;
        for &dt in frames {
            t += dt;
            // Inputs change on step boundaries, so different frame splits see the same input in every step.
            let k = (t * 2.0) as u32;
            let mut r = Rng((k * 2654435761) | 1);
            game.input = game::Input {
                buttons: if k.is_multiple_of(3) { B_ROLL } else { 0 },
                ..game::Input::moving(r.range(-1.0, 1.0), r.range(-1.0, 1.0))
            };
            game.update(dt);
            if game.choosing {
                game.choose(0);
            }
        }
        game.state_hash()
    }

    #[test]
    fn same_seed_and_inputs_replay_the_same_run() {
        let frames = vec![1.0 / 60.0; 60 * 40];
        let a = replay(11, &frames);
        assert_eq!(a, replay(11, &frames));
        assert_ne!(a, replay(12, &frames));
    }

    #[test]
    fn frame_rate_does_not_change_the_simulation() {
        // One 1/30 s frame runs the same two steps as two 1/60 s frames.
        let mut game = Game::new(4);
        game.running = true;
        let mut other = Game::new(4);
        other.running = true;
        game.input = game::Input::moving(0.7, -0.2);
        other.input = game::Input::moving(0.7, -0.2);
        for _ in 0..600 {
            game.update(1.0 / 30.0);
            other.update(1.0 / 60.0);
            other.update(1.0 / 60.0);
        }
        assert_eq!(game.steps, 1200);
        assert_eq!(game.state_hash(), other.state_hash());
    }

    #[test]
    fn player_dies_when_idle() {
        let mut game = Game::new(3);
        game.set_view(640.0, 360.0);
        game.running = true;
        game.enter_room(0);
        for _ in 0..(60 * 900) {
            game.update(1.0 / 60.0);
            if game.choosing {
                game.choose(0);
            }
            if game.over {
                break;
            }
        }
        assert!(game.over);
        assert_eq!(game.state[11], 1.0);
    }
}
