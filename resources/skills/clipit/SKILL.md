---
name: "clipit"
description: "/clipit followed by a YouTube URL: download a video or live, map its topics, pick coherent cuts and edit them for YouTube (speaker-aware framing, camera moves, captions, hook, intro/outro), plus Shorts, A/B thumbnail designs and README, saved to D:\\videos."
---

# /clipit

Turns one YouTube video (a long live, or a regular upload such as a react or commentary video) into one or more edited, upload-ready cuts, the way we did it by
hand in the first session: download -> transcript + topic map with timestamps -> choose coherent cuts ->
edit (dead-air removal, punch-ins, close-ups, extremely smooth eased zoom in/out, crop, stabilization when the
image shakes, hook, profile intro + end screen, -14 LUFS audio) -> Shorts -> A/B thumbnail designs -> README with title,
description and chapters -> MP4s in `D:\videos\<date> - <title>\`.

## Invocation

- `/clipit <url>`: run with the default profile (ask which one if there are several and none is default).
- `/clipit <url> --profile <name>`: run with a named profile.
- `/clipit profiles`: list profiles. `/clipit new-profile` and `/clipit edit-profile <name>`: create or change one.
- No URL given: ask for it.

## Where everything lives

| What | Where |
|---|---|
| Settings + profiles | `D:\videos\.clipit\config.json` |
| Toolkit (scripts, face and speaker models, fonts) | `D:\videos\.clipit\toolkit\` (backup: `D:\videos\.clipit\clipit_toolkit-20261107.tar`) |
| Style guide per profile | `D:\videos\.clipit\style\<profile>\style.md` (+ `reference\` thumbnails/titles) |
| Thumbnail design references | `D:\videos\.clipit\style\references\cortesdombl\` (36 @CortesdoMBL thumbnails, the source of design B) |
| Brazilian react references | `D:\videos\.clipit\style\references\react_br\` (`channels.tsv`: the big BR react channels; `videos.tsv`: their recent titles and views) |
| Thumbnail pattern per profile | `D:\videos\.clipit\toolkit\patterns\<profile>.json` (design P) |
| Transfer staging | `D:\videos\.clipit\work\<run_id>\` (moved to `_to_delete` at the end) |
| Leftovers for the user to empty | `D:\videos\.clipit\_to_delete\` (clipit never deletes anything inside `D:\videos`) |
| Results | `D:\videos\<YYYY-MM-DD> - <video title>\` |
| Cloud work | `~/clipit/toolkit`, `~/clipit/runs/<run_id>/` |

If the toolkit folder is missing, stop and tell the user it must be reinstalled from the backup tar.

## Environment rules (learned the hard way, follow them)

- The user's computer is Windows. `mcp__remote-devices__device_bash` runs a Linux VM there, with granted folders
  mounted at `$HOME/mnt/<folder>` (`D:\videos` -> `$HOME/mnt/videos`). Each call is at most about 170 s, and
  background processes die between calls, so every long job is a resumable script that you call again until it
  prints `complete`.
- Writing into the mounted folder is slow (~3.5 MB/s). The VM's local `$HOME` is fast (~7 GB free), so download
  and cut there and write only the transfer chunks to `D:\videos\.clipit\work\<run_id>`.
- YouTube downloads only work from the user's computer. The cloud workspace gets HTTP 429.
- Heavy processing (transcription, analysis, rendering) runs in the cloud workspace with
  `setsid nohup ... > log 2>&1 < /dev/null & disown`, then poll with `sleep` (up to ~9 min per Bash call).
  Plain `nohup &` jobs get killed.
- Computer to cloud: `device_stage_files` takes one file of up to ~190 MB per call reliably (bigger ones time
  out). The toolkit writes `*.partNN` chunks of 190 MB; stage them one per call, then `cat` them together in
  the cloud.
- Cloud to computer:
  1. Copy the file under `/mnt/user-data/outputs/`.
  2. Call `SendUserFile` to get a `file_uuid` (chat limit 400 MiB per file).
  3. Call `device_commit_files` (limit 400 MB per file).
  4. For videos over ~340 MB, `split -b 340000000 -d` first. Commit the parts into the work folder, then run
     `toolkit/device/join.sh TARGET part00 part01 ...` until it prints `complete`, and compare `md5sum` on both
     sides. Caption the part uploads as transfer chunks so the user knows not to open them.
- Re-sending a changed file (a toolkit deploy): copy it under a new name in `/mnt/user-data/outputs/` first.
  Committing the same staged path a second time can write the earlier upload. Check `md5sum` on both sides after
  every deploy, and back up the old file beside it (`<file>.vN-<date>`).
- **Never ask for permission.** A clipit run never stops on an approval prompt:
  - Never call `device_request_delete_permission`, even when a delete fails with "Operation not permitted". Nothing
    in the pipeline deletes inside `D:\videos`. Leftovers are moved with `mkdir -p` + `mv -n` into
    `D:\videos\.clipit\_to_delete\` (add a `-HHMMSS` suffix when the name is taken, then check the move happened),
    and the final message says in one line that this folder can be emptied.
  - Overwriting a file in `D:\videos` is fine (a write, not a delete); removing one is not.
  - Delete freely in the VM's own `$HOME` and `/tmp` and in the cloud workspace: no permission is involved there.
    Scripts that clean up after themselves with `rm` (`react_refs.sh`) get an output path on the VM's own disk,
    never in `D:\videos`.
  - Call `device_request_folder_access` only when `D:\videos` isn't already in `get_device_info`'s
    `connectedFolders`. The app requires that one consent before anything can touch the folder and the skill can't
    skip it; keeping `D:\videos` added to the task in the desktop app avoids it.
  - If the built-in browser reports that a site needs approval, don't call `request_access`: skip the on-screen look
    and work from the text the toolkit scripts saved (`react_refs.sh`, `channel_study.sh`).
  - Don't pause for "should I continue?" either: announce choices with SendUserMessage and keep going. The only
    questions left are the ones the pipeline can't answer by itself: missing config (profile, language, new profile
    details), the one-time rights check for a new channel, and a missing cookies file.
- Never read, print or copy the contents of a cookies file.

## Step 0 - setup (every run)

1. Call `get_device_info`. If `D:\videos` is in `connectedFolders`, go on. If it isn't, call
   `device_request_folder_access(["D:\\videos"])` without asking first; it's the only request a run may make (see
   "Never ask for permission"). Never call `device_request_delete_permission`. If folder access fails because the
   folder doesn't exist, ask the user to create it.
2. `cat $HOME/mnt/videos/.clipit/config.json`.
3. Choose the profile: the `--profile` flag, else `default_profile`. If there are several profiles and no
   default, use AskUserQuestion with the profiles plus "Create a new profile".
4. **New profile flow:**
   - Ask for the name, intro file, outro/end-screen file (either may be "none"), reference channel URL (for the
     style guide) and host name.
   - Check the intro and outro exist with `ffprobe` on the computer.
   - Add the profile to config.json with a short python read-modify-write on the computer. Set
     `metadata_language: null` and `description_footer: ""`.
   - Profiles share everything else. Switching profile only changes intro, outro, reference channel, language
     and style guide.
5. **If `metadata_language` is null**, ask once which language to use for titles, descriptions and thumbnail
   text (suggest the reference channel's language) and save it. Everything else (README structure, messages)
   follows the user's own language preference.
6. **If the profile's `style_guide` file is missing (its first run)**, run the channel study:
   - Run `bash toolkit/device/channel_study.sh <reference_channel> $HOME/mnt/videos/.clipit/style/<profile>/reference 30`.
     It saves the titles (with view counts) and descriptions. Read them on the computer.
   - Look at the reference channel's videos page in the built-in browser (the recipe in step 8, item 0), and read
     the Brazilian react pattern in `style\esquerda_em_cortes\style.md`. Thumbnails are looked at on screen, never
     saved.
   - Write `style.md` with the same sections as `style\esquerda_em_cortes\style.md`: title formula with real
     examples and the best performers, description template, thumbnail layout, text treatment (font, colours,
     placement, quote usage), and the toolkit mapping.
   - Save it and set `style_guide` in config.json.
   - Create the profile's thumbnail pattern `toolkit/patterns/<profile>.json`: copy `esquerda_em_cortes.json` and
     adapt the host's side and size, the colours, the fonts and the brand frame to the reference channel. Every
     cut's design P follows it.
7. Stage the toolkit:
   - Run `mkdir -p $HOME/mnt/videos/.clipit/work && tar cf $HOME/mnt/videos/.clipit/work/tk.tar -C $HOME/mnt/videos/.clipit toolkit`.
   - Stage `tk.tar` and extract it to `~/clipit/`.
   - Run `pip install --break-system-packages -q faster-whisper opencv-python-headless pillow numpy scipy onnxruntime`
     only for what's missing.
8. **Rights check:** after the download (step 1), read `channel_url` from `info.json`. If it isn't in
   `config.rights_confirmed`, ask the user to confirm they have the creator's permission to re-edit and publish
   this channel's videos. Members-only content needs explicit permission. If they confirm, save the channel. If
   they don't, stop.

## Step 1 - download (user's computer)

- Use `run_id = YYYYMMDD-<youtube id>`.
- Call `bash $HOME/mnt/videos/.clipit/toolkit/device/download.sh "<url>" <run_id>` repeatedly until it prints
  `complete`. It resumes and caps at 1080p.
- If the error mentions members-only or sign-in:
  1. Ask the user to install "Get cookies.txt LOCALLY", export youtube.com cookies while signed in with the
     member account, and save them as `D:\videos\.clipit\cookies.txt`.
  2. Re-run with that path as the 3rd argument.
  3. After the download completes, don't delete the cookies file yourself (that would need a delete permission).
     Tell the user in one line to delete `D:\videos\.clipit\cookies.txt`, since it holds their YouTube login, and
     repeat that line in the final message.

## Step 2 - audio and overview frames

1. On the computer, call `bash .../device/prep.sh <run_id> $HOME/mnt/videos/.clipit/work/<run_id>` until
   `complete`. It writes `audio.ogg`, `frames.tar` (one frame per minute) and `info.json`.
2. Stage the three files into `~/clipit/runs/<run_id>/` and extract `frames.tar` there.
3. In the cloud, run `python3 transcribe.py <run_id> small <lang>` in the background (about 1 min per 10 min of
   audio, resumable) and `python3 sheets.py <run_id>`.

## Step 3 - topic map

1. Read `transcript.txt` and look at every `sheets/sheet_N.jpg`.
2. Write `timestamps.md`: every segment with start-end and what it is, for example:
   - waiting screen
   - "<host> talks about X"
   - "react: <channel/person> - <video subject>"
   - chat/superchat reading
   - sponsor/promo
   - charity report
   
   Add sub-timestamps inside long segments, and use the frames to see when the screen switches to another
   video and back.
3. Mark the exact start and end of every topic and of every long comment by the host, not only the big
   blocks. For a regular upload these are the building blocks of the cut (see step 4).
4. Note whether the source is a live: `was_live` / `live_status` in `info.json`.

## Step 4 - choose the cuts

- **Source type decides the approach:**
  - **Live:** use the bullets below as written. Each cut is one contiguous range with a few `remove` ranges.
  - **Regular upload (not a live):** don't use the whole video. The goal is a new product built from the
    original, so YouTube recognises it as original content rather than a re-upload.
    - From the topic map, keep only the strongest topics and the host's long comments that serve one theme.
      Drop the rest: weaker reacts, off-theme bits, repeated jokes. Prefer the host's own commentary, since
      that's the original contribution.
    - Assemble the cut from those segments. `S` is the start of the first kept segment and `E` the end of
      the last. Every gap between kept segments goes in `remove`. Each segment starts where a topic or comment
      starts and ends after a conclusive line, on word boundaries from `words.py`.
    - A video of about 30 minutes usually becomes one cut, or two when it holds two distinct themes that each
      fill `min_cut_minutes`. Together the cuts should use clearly less than the whole video (about half to
      two-thirds). Never cover a regular upload end to end.
    - Place chapters only at the start of a kept segment or inside one.
- **Length:** each cut must be coherent and self-contained: one react, or one theme of the host talking. Keep
  it between `min_cut_minutes` and `max_cut_minutes` (10-40) unless the user asked otherwise. For a live, make
  as many as make sense (usually every react plus the strongest talking blocks).
- **Precise boundaries:** run `CLIPIT_LANG=<lang> python3 words.py <run_id> A-B ...` for word-level times.
  - Start right before the sentence that introduces the topic. For a react, include the host's lead-in line
    ("vamos ver...").
  - End after a conclusive line or punchline, not mid-thought.
  - `plan.py` then moves every edit point (`S`, `E`, each `remove` edge, the hook) into the nearest gap between
    words within 0.5 s and logs how many it moved. Transcript times alone put about half of the edit points of
    the first 14 cuts inside a word (clipped first or last syllables). The snapped values are saved in the
    plan's `cut`.
- **Inside the cut:** list `remove` ranges for clear off-topic inserts of 5 s or more (superchat ads, unrelated
  chat reading, time-limited promos).
- **Hook:** 15-30 s of complete sentences inside the cut. Pick the strongest conflict, punchline or claim.
  - It can also be a **montage**: `"hook": [[a, b], [c, d], ...]`, 2-4 strong complete lines of 4-10 s each,
    in order. The jumps between them get zoom-blur reveals and whooshes.
- **Names** (optional): `"names": [{"t": T, "name": "Lucas Pavanato", "role": "deputado estadual"}]`.
  - Each entry shows an animated name tag at original time `T`, the first time that guest speaks.
  - Only add people you can name for sure from the video or the transcript. Never guess.
- **Shorts:** `"shorts": [[a, b, "TITLE"], ...]`, the profile's `shorts_per_cut` moments (default 2).
  - Each is 35-55 s, a complete thought with its payoff, inside one kept block of the cut.
  - The title is the punchline in caps, under the same rules as thumbnail text: never invented.
  - Without this field, `shorts.py` picks moments by speech density, loud moments and the hook.
- **Pro layer:** copy the profile's `pro` settings into run.json `"pro"` (captions, cards, grade, sharpen, sfx,
  audio_polish, camera, and `music`: a cloud path to a track you have the rights to, or null).
- **Style:** `talk` (host on camera) or `react` (another video on screen most of the time).
- **Chapters:** `[[T, "title"], ...]` on the original timeline. The first chapter is at `S`. Write the titles in
  `metadata_language`.
- Write `~/clipit/runs/<run_id>/run.json`:

```json
{"run_id": "...", "profile": "esquerda_em_cortes", "video_url": "...", "video_title": "...", "channel_url": "...",
 "intro": null, "outro": null,
 "cuts": [{"id": 1, "name": "Cut 1 - <working title>", "style": "react",
           "S": 3122.1, "E": 4489.6, "remove": [[a, b]], "hook": [3447.0, 3469.5], "hook_label": "...",
           "src_start": 3107.1, "chapters": [[3122.1, "..."], [3303, "..."]],
           "names": [], "shorts": [[3200.5, 3248.0, "..."]], "caption_fixes": {}}],
 "pro": {"captions": true, "cards": true, "grade": {"contrast": 1.06, "saturation": 1.08, "vignette": 0.1},
         "sharpen": true, "sfx": true, "audio_polish": true, "music": null, "camera": true}}
```

- Set `src_start = S - 15` (0 when `S` is under 15). Copy the source with `END = E + 15`; for a cut built from
  segments this one copy includes the removed gaps, which is fine. The hook must lie inside `[S, E]`.
- Tell the user (SendUserMessage) which cuts you chose and why, as a short list. Then continue without waiting.
  This is an automated pipeline, so stop only if they reply with changes.

## Step 5 - sources to the cloud

1. For each cut, on the computer, run
   `bash .../device/src.sh <run_id> <id> <src_start> <E+15> $HOME/mnt/videos/.clipit/work/<run_id>` until
   `complete`. It's a lossless copy split into 190 MB `cutN.partNN` chunks.
2. Stage the chunks one per call, then run `cat cutN.part* > ~/clipit/runs/<run_id>/src/cutN.mkv`.
3. Stage the profile's intro and outro files and put their cloud paths in run.json `intro` and `outro`.

## Step 6 - analyze, plan, render (cloud, background)

1. Run `align.py <run_id>` first. Every cut must print `OK`. If one prints `SOURCE DOES NOT COVER`, recopy that
   source with wider margins.
2. Run `python3 analyze.py R && python3 transcribe_cut.py R` in the background.
   - `transcribe_cut.py` writes `analysis/cutN_words.json`: word timings for the captions and for removing
     hesitations. It uses the run's own names and titles as a vocabulary hint.
   - Then print the captions with `python3 transcribe_cut.py R --print N` and skim them. Put misheard names and
     phrases into the cut's `caption_fixes` (`{"PADREIRA": "PADROEIRA", "EU CHOROU": "O CHORO"}`).
3. Then, in one background chain:
   `python3 plan.py R && python3 render.py R && python3 shorts.py R N K` (once per cut, K =
   `shorts_per_cut`) with output to `runs/R/pipeline.log`.
   - analyze: faces, scene changes and shake detection, then the **speaker pass**. It writes
     `analysis/cutN_spk.json`: 25 fps face tracks, each scored by an active-speaker model (Light-ASD,
     `models/light_asd.onnx`, via `asd.py` and `speakers.py`). That tells the plan who is talking at every
     moment. To redo only this pass, run `analyze.py R --speakers-only`.
   - plan: dead-air removal, shots, framing, stabilization flags, hook. The log prints the speaker-turn cuts and
     who each shot frames (`host`, `guest`, `together`, `dialog`, `offscreen`, `quiet`).
   - render: sub-pixel smooth zooms, the camera moves and the finishing layer (see below), stabilization,
     hook -> intro -> cut -> end screen, -14 LUFS audio.
   - shorts: 1080x1920 versions of the chosen moments (`out/<cut name> - short K.mp4`).
4. After the plan, run `python3 qa_focus.py R N` for every cut. It takes seconds and needs no render.
   - It prints the share of zoomed speech that frames the person talking, and how often one of two people
     talking at the same time is cropped out.
   - Aim for at least 85% on the talker, at most 10% on a silent person, and at most 10% with a co-talker
     cropped out. It exits with code 1 above either 10%.
   - Fix the shots it lists as in step 7, item 3.
5. Expected times, as a share of the content duration:
   - analysis: about 0.9x (0.3x for faces and motion, 0.6x for the speaker pass)
   - captions transcript: about 0.3x
   - render with the pro layer: about 1.4x
   - Shorts: about 1.3x their own length
   Poll the log with long sleeps.

What the edit does (tuned in the first session; don't re-tune without a reason):

- **Jump cuts:** pauses of 0.55 s or more shrink to about 0.3 s.
  - A kept piece shorter than 0.5 s (a breath, a click, a one-syllable word between two pauses) gets one of its
    pauses back and joins a neighbour, so there are no double jumps.
  - Every jump cut, every camera or scene change and every speaker turn starts a new shot with a different
    framing, so cuts are hidden.
  - A long take is split in a gap between words, never mid-word.
  - Hesitation sounds ("ãh", "hum", a drawn-out "ah") and stutters of short words ("eu eu", "de de") are cut
    out. This is conservative: interjections ("Ah, mas..."), "o que que é", emphatic repeats and "é" (a verb)
    stay.
  - J-cuts: at a speaker turn, the new speaker's voice starts about 5 frames before the picture switches to him.
- **Framing mix:**
  - wide (chat visible)
  - medium and close-up on the detected face
  - **the framing follows the voice: the person talking gets the biggest frame.** Whoever is speaking must be
    the largest thing on screen. `plan.py` reads who is talking at every moment from `analysis/cutN_spk.json`.
    Every zoom (medium, close-up, zoom in/out, punch-in) targets the person talking during that shot.
    - **Never frame a silent face while someone else talks.** That rules out the listening host, the frozen face
      of a paused video, a bystander, and the other half of a split screen.
      - This was the main defect when the first 14 cuts were reviewed with `audit.py`.
      - The person talking filled the big frame for only 24-74% of the speaking time (50% overall).
      - A third to half of all zoom shots sat on someone silent.
    - **The host talking** (over a paused or a playing video) gets a close-up on his webcam.
      - The zoom makes the webcam box fill about 85% of the frame height (up to 2.9x), with two sizes
        alternating to hide the cuts.
      - A zoom of about 2x isn't enough: the frozen face behind the webcam box stays bigger than him.
    - **A guest talking** gets a medium shot, a close-up or a slow zoom on him.
      - Wide is allowed only when he's already the biggest face in the full picture.
      - If a bigger silent face sits beside him (split screen), the zoom tightens until that face leaves the
        frame.
    - **Two or more people talking at the same time, all on screen: all of them stay in the frame.** This
      covers an argument, crosstalk, and people laughing over each other.
      - The shot becomes a two-shot: the tightest frame that holds every one of their faces with head-and-shoulders
        room (zoom 1.1-1.6). It is wide when they are too far apart, for example the host's webcam plus a guest.
      - It counts when the overlap is at least 0.6 s and at least 20% of the shot's speech, and the second voice
        is confident (ASD score above 1.0). An "é" or "não" said over someone doesn't count.
      - Two people trading lines so fast that neither one dominates also get the two-shot.
      - Consecutive two-shots change size to hide the cut.
      - A single-person close-up that crops out someone who is talking at the same time is a defect.
        `qa_focus.py` reports it.
      - In the debate cut, the old single-person zooms cropped out one of the two arguing people 37-63% of the
        time they talked over each other. With this rule it's 3-9%.
    - **A speaker turn** (at least 1 s on each side) starts a new shot. That includes the start and end of a
      stretch where several people talk at once. The cut lands in the gap just before the new speaker's first
      word, at least 1 s from other cuts.
    - **Stay wide** when the person talking can't be seen (a narrator, a phone clip, a face too small or cut off).
    - **Punch-ins** happen only on a loud moment of the person who is talking, never on someone else's laugh.
    - **Finding the host:** `plan.py` takes the person on the webcam box (the small face that stays in the same
      place for most of the cut). Without `cutN_spk.json` (an old run) it falls back to the face-only rule: a
      host close-up while the reacted video is paused (`PAUSED_DIFF`).
  - **close-ups only on live faces.** Every zoom (medium, close-up, zoom in/out, punch-in) targets the face of
    someone in the react. Never zoom into a static image: a screenshot, tweet, map, photo, poster, chart, a TV
    screen in the studio, empty frame centre, or a paused video. `plan.py` enforces this: a face counts only if its
    region changes between the 2 fps analysis frames (`LIVE_DIFF`). With no live face on screen the shot stays
    wide.
  - zoom-in and zoom-out last 3 s or more with smootherstep easing and sub-pixel warping, so they're extremely
    smooth
  - **zoom-ins are rare:** a slow zoom-in on about 6% of shots, and a punch-in on a loud moment (laugh, shout)
    at most once every 4 shots
- **Stabilization:** only where the whole frame shakes (global motion; gestures don't count). Uses feature
  tracking with trajectory smoothing and a small 1.08 zoom to hide borders.
- **Camera moves (pro layer, `plan.pro_camera` + `render.camera_at`).** Restraint over flash.
  - **Follow:** the frame follows the speaker's head with a soft spring and a dead zone. The shot breathes
    without jitter, and a guest looking to one side gets more space on that side.
  - **Drift:** static medium shots and close-ups of 3 s or more slowly pull out (-4%) or push in (+3.5%),
    alternating, pulls first.
  - **Snap zoom:** punch-ins become 6-frame snap zooms with motion blur, a short impact shake and an impact
    sound.
  - **Whip pan:** 7 frames with motion blur and a whoosh, only between two guests of similar size side by side in
    one continuous take, at most once every 40 s.
  - **Zoom-blur reveal:** 9 frames with a whoosh at a chapter start, after a removed chunk and at hook-montage
    jumps, at most once every 20 s.
  - **Split screen** (`kind` `S2`): two people talking at once who are too far apart for one frame (2 s or more)
    each get their half, side by side.
  - **Banners:** a burned-in bottom banner (Luide's "RUMO AOS 500K" / "MULTIRÃO DOS 500K") is found
    automatically by `banner.py` and cropped out. Other banners can be listed in run.json
    `"crop_bottom": [[t0, t1, fraction]]`.
- **Finishing (pro layer, `fx.py`, run.json `pro`).**
  - **Captions:** word by word in the profile's caption style (see style.md). The word being said is
    highlighted. A word said at a loud moment pops bigger. A caption line never spans a cut.
  - **Chapter cards** (top left, 3 s) at every chapter after the first, and **name tags** from `names`.
  - **Look:** colour grade (contrast, saturation, light vignette). Zoomed crops are sharpened, with Lanczos
    scaling from 1.8x up.
  - **Sound:** synthesized whoosh, impact and pop effects sit under the voice, so there are no licensing issues.
    Audio gets a high-pass filter and gentle compression before the -14 LUFS normalisation. With `pro.music`,
    a music bed plays under the hook and ducks under speech.

## Step 7 - QA (every cut)

1. Check with `ffprobe` that the audio and video durations match within 0.1 s, and that the file is an MP4:
   `format_name` includes `mp4`, video codec `h264`, audio codec `aac`. If the codecs are right but the container
   isn't, remux with `ffmpeg -i IN -c copy -movflags +faststart OUT.mp4`; otherwise re-encode to H.264 + AAC.
2. Make a 24-frame contact sheet with fast seeks (`ffmpeg -ss t -i out.mp4 -frames:v 1`) and look at it. Check
   for faces cut off, bad crops, and that the intro and end screen are in place. Every zoomed frame must be
   centred on the face of someone in the react; a zoom on a static image (screenshot, photo, paused frame, TV
   screen) or on empty space is a defect: fix it as in item 3 (`kind` `W`, or move `fx`/`fy` to a live face).
   The person talking must be the biggest thing on screen: when the host talks over the paused video, the frame
   is a close-up on his webcam (`kind` `C`, `fx`/`fy` on his face), not the frozen picture. Look first at the
   shots `qa_focus.py` lists. Also check:
   - captions are readable and spelled right
   - chapter cards appear
   - no burned-in banner shows
   - transitions read as motion, not as ghost copies
   - the audio measures -14 LUFS (`ffmpeg -af loudnorm=print_format=summary`)
   - the Shorts: title box, captions, and the speaker in frame
   To measure focus on the finished file, run `python3 audit.py OUT.mp4 DIR`. The first pro render measured
   `big_face_talking` 0.74 (it was 0.24 before).
3. To fix one region:
   - Edit that shot's `frame` in `plans/cutN.json` (for example set `kind` to `W` with `z0`/`z1` of 1).
   - Delete the affected `render/cutN/pNNN.mp4` file.
   - Run `render.py R N` again. Only missing pieces re-render.

## Step 8 - thumbnails (every cut)

Step 8 needs only the analysis and the plan, so run it while the render runs.

0. **References first, for every cut.** Before choosing frames or text, see what the big Brazilian react channels
   do with the same people or topic:
   - On the computer, run `bash .../device/react_refs.sh topic "<people or topic of the cut>"
     $HOME/clipit/<run_id>/refs_cutN.tsv` (the VM's own disk: the script removes its temp files with `rm`, which
     fails inside `D:\videos`). It lists the top 30 YouTube results by views (text
     only) and prints a search link.
   - Open that link in the built-in browser and look at the thumbnails of the top 6-10 results from big channels.
     The pane may be hidden, which makes YouTube draw late. Navigate, wait ~8 s, take a tiny screenshot to wake it,
     wait 3 s, then take the real screenshot (retry once). If it still won't draw, work from the titles and views
     in the TSV.
   - If `style/references/react_br/videos.tsv` is older than 30 days, refresh it on the VM's own disk: `mkdir -p $HOME/clipit/react_br && cp
     $HOME/mnt/videos/.clipit/style/references/react_br/channels.tsv $HOME/clipit/react_br/`, then run
     `react_refs.sh channels
     $HOME/clipit/react_br` until `complete`, and copy its `videos.tsv` over the one in
     `style\references\react_br\` (overwriting is fine; deleting isn't). Then look at 3-4 of those
     channels' video pages again. If their pattern has changed, update style.md and the profile pattern.
   - Write `thumbs/cutN/refs.md`: 3-5 lines on what the top thumbnails for this topic show (faces, expressions,
     VS, quoted line, recurring words), what to borrow, and what to avoid.
   - Take the approach, not the material. Never copy their text word for word, and never download or reuse their
     thumbnails; they're looked at on screen only.
1. Run `python3 thumbs.py R N candidates`, then look at `thumbs/cutN/candidates.jpg`. Candidates include
   full-screen host frames taken from the run's other cuts.
2. Pick the frames, following the style guide:
   - `--a IDX[:FACE]`: the other person (left). `--b IDX[:FACE]`: the host (right). Both need the strongest
     emotion in the cut (open mouth, laugh, frown), sharp, with the face at least ~150 px tall.
   - Optional `--c IDX[:FACE]`: a third person who matters to the story. Design B puts them in the middle.
   - Optional `--bg IDX`: a frame of the reacted content (the clip, the tweet, the studio). It goes behind designs
     B and P, and becomes P's card with `--layout react`. The default is frame `a`, blurred.
   - For cutouts, prefer frames where the person stands apart. The cutout keeps the whole silhouette connected
     to the face, so anyone touching them comes along.
3. Run `python3 thumbs.py R N compose --a .. --b .. [--c ..] [--bg ..] --style channel --text "MAIN|LINE 2"
   --quote "REACTION" [--quote-to host|guest|extra] [--layout faceoff|react]`. It makes the profile's own design
   plus 4 genuinely different ones, so YouTube's Test & compare tests real alternatives, not near-copies:
   - **P (profile pattern):** the profile's own look, from `toolkit/patterns/<profile>.json` (the profile comes
     from run.json `profile`).
     - For esquerda_em_cortes: a red rounded brand frame, Luide cut out big on the right, a yellow Luckiest Guy
       line bottom-left, a white reaction quote top-right, and a dark red blurred background. style.md has the
       details and the reference study behind it.
     - `--layout faceoff` (default): the other person is cut out on the left.
     - `--layout react`: the reacted video or tweet (`--bg` frame) becomes a tilted card on the left. Use it when
       there's no clear opposing face. It has no mirrored variant, since the card would read backwards.
   - **A (split):** the channel's current look, two photo panels with a lightning seam. Also exported clean
     (no text).
   - **B (mbl):** the @CortesdoMBL look.
     - The people are cut out with a dark soft shadow around the silhouette, over a darkened context picture.
     - A thick yellow frame goes around the whole image.
     - Two heavy condensed lines sit at the bottom: white, then red.
     - A small quoted label has a red curved arrow pointing at the face of whoever said it (`--quote-to`).
   - **C (pop):** cutouts with a white outline and a dark shadow over a bold red radial background with rays.
   - **D (vs):** a tinted diagonal split, the two people facing each other, a big VS between them.
   - The left person is turned to face the host, and the host to face left, using the face yaw.
   - **Rule: every design also gets a variant with the LEFT person mirrored** (`..., mirrored`), so one of the
     two always has the faces turned toward each other. The host and the text are never flipped.
   - It also writes `thumbs/cutN/ab_sheet.jpg`: every design next to its mirrored variant.
   - The first compose of a session downloads the IS-Net matting model (~170 MB) into `toolkit/models/`. After
     that, a cut takes about 15 s. `--designs BD` redoes only some designs.
4. Look at the sheet. Redo with other frames or text when any of these checks fails:
   - Faces are sharp, and no eye or mouth is under text. The toolkit keeps the text in the bottom ~37%; if the
     text comes out small, shorten it.
   - Cutout edges are clean: no piece of a neighbour, no missing head or hair. If a cutout is bad, pick another
     frame for that person.
   - In the mirrored variants, no logo, caption or on-screen text reads backwards. If one does, say so in the
     README and recommend the other variant.
5. Choose the **3 for Test & compare**: the strongest designs that are most different from each other.
   - Normally that's the profile design (P) plus the two others that differ most from it and from each other
     (for example B and D), each in its better orientation. Let `refs.md` tip the choice: what works for this
     topic on the big channels.
   - If the cut has several good expressions or texts, vary those too.
   - List the 3 in the README.
6. Text rules:
   - Write it in `metadata_language`, following style.md.
   - The main line is 2-5 words: the conflict or the punchline. The quote is 1-3 words.
   - It must reflect what really happens in the cut.
   - Never put invented words in a real person's mouth. Quoted text was actually said in the cut, or is clearly
     the host's reaction.

## Step 9 - README

1. Get each cut's chapter list with `python3 chapters.py R N`. It maps chapters through the hook, intro and
   jump cuts.
2. Write `README.md`. Structure and labels follow the user's language preference; the metadata itself is in
   `metadata_language`. For each cut include:
   - file name and duration
   - **ideal title** (style guide formula, 100 characters max, ideally 40-60) plus 2 alternatives
   - **ideal description**: the style guide template, with the original video URL, credits, chapters and the
     profile `description_footer`
   - tags (10-15)
   - **thumbnails (A/B):** every file name, then the 3 to load into YouTube's Test & compare, each with one line
     on why (different design, face or text). Add one line from `refs.md` on what the big channels do for this
     topic. Flag any mirrored variant with backwards text.
   - the cut's range in the original video
   - a **Shorts** section: for each Short, its file, duration, title (caps, from the moment's punchline) and a
     2-3 line description ending with the channel link and `#shorts`
3. Put the full-video `timestamps.md` in the output folder too.

## Step 10 - deliver and clean up

1. Create the output folder `D:\videos\<YYYY-MM-DD> - <video title>\`, with characters that Windows forbids
   (`<>:"/\|?*`) removed.
2. Name the files:
   - videos: `<N> - <YouTube title>.mp4`
   - thumbnails: `<N> - thumbnail P (<profile label>).jpg` (for example `P (eec)`), `<N> - thumbnail A (split).jpg`,
     `<N> - thumbnail B (mbl).jpg`, `<N> - thumbnail C (pop).jpg` and `<N> - thumbnail D (vs).jpg`
   - each thumbnail's mirrored variant, for example `<N> - thumbnail B (mbl, mirrored).jpg`
   - `<N> - thumbnail (clean).jpg`, and the sheet as `<N> - thumbnails (A-B sheet).jpg`
   - Shorts: `<N> - short <K>.mp4`
   - plus `README.md` and `timestamps.md`
   - Before adding files to an existing output folder later, check whether the user moved it into
     `D:\videos\enviados\` (already uploaded). If so, write the new files there, not into a new top-level folder.
   - **Output rule: every video delivered to the output folder is an `.mp4` file** (H.264 video, AAC audio,
     `+faststart`), checked as in step 7. Never deliver `.mkv`, `.webm`, `.mov` or transfer chunks as finished
     videos; those are only intermediate files and must not be left in the output folder.
   - **YouTube version rule: every cut is always delivered as its YouTube version, one playable 16:9 MP4**
     (1920x1080, H.264 + AAC, `+faststart`, -14 LUFS) named `<N> - <YouTube title>.mp4`. This is the main
     deliverable of every run. Vertical Shorts are extra and never replace it.
3. Deliver small files with SendUserFile and commit them straight into the folder. Deliver videos through the
   split, commit and `join.sh` flow, then check md5.
   - Then send each cut's YouTube MP4 in the chat too, with SendUserFile, so the user gets the MP4 itself and not
     only `.partNN` transfer chunks. If the file is over 395 MiB (the chat limit is 400 MiB), send a chat copy:
     the same video re-encoded with two-pass H.264 to fit under 395 MiB (still 1920x1080, AAC 160k, `+faststart`),
     named `<N> - <YouTube title> (chat copy).mp4`. Caption it as the YouTube version and say that the
     full-quality MP4 is in the output folder. The chat copy never goes into the output folder.
4. Cleanup (no permission requests, see the environment rules):
   - Delete `$HOME/clipit/<run_id>` on the computer (the VM's own disk).
   - Move `D:\videos\.clipit\work\<run_id>` into `D:\videos\.clipit\_to_delete\` with `mkdir -p` + `mv -n` (add a
     `-HHMMSS` suffix if that name exists) and check that it moved. Never `rm` inside `D:\videos`.
   - Delete the cloud run's big files (`src/`, `render/`).
5. Final message: the folder path and a short table of cuts (MP4 file name, title, duration), saying in one line
   that these are the YouTube versions (16:9, 1920x1080 MP4) and that any `.partNN` files seen in the chat were
   only transfer pieces. Add one line saying that `D:\videos\.clipit\_to_delete\` holds the transfer files and
   can be emptied (and the cookies reminder, if a cookies file was used). Nothing else.

## Reviewing delivered videos (when the user asks)

This covers any finished MP4, including cuts made in other sessions:

1. Bring each MP4 to the cloud. On the computer, cut it into 190 MB pieces with
   `dd if=IN of=PART bs=1M skip=<190*i> count=190`, a few pieces per call (the mounted folder writes at about
   1 min per 190 MB). Stage one piece per call, then `cat` them together.
2. Run `python3 audit.py VIDEO.mp4 OUT_DIR` in the background, one video at a time (about 0.6x real time on 2
   cores). It prints:
   - `big_face_talking`: aim for 0.80 or more
   - `wrong_face`: aim for 0.08 or less
   - `talker_offscreen`
   - the moments when a silent face fills the big frame
3. Look at `python3 audit.py sheet OUT_DIR/audit.json sheet.jpg T1,T2,...`. Green boxes are people talking, red
   are silent.
4. Turn what you learn into `plan.py` rules and this skill. Back up the old toolkit file beside it first.

## Troubleshooting

- **The wrong person is framed:** run `qa_focus.py R N`.
  - The plan log's `talker per shot` shows the cause.
  - Many `offscreen` shots while faces are visible means those faces are too small (under ~54 px) or in
    profile.
  - Many `together` shots means people talk over each other. Two-shots are right there; if they look wrong, the
    second voice threshold is `COTALK` (1.0) in `plan.py`.
  - Many `dialog` shots means two people trade lines but one of them isn't on screen; those stay wide.
- **A host close-up looks soft:** the webcam is upscaled up to 2.9x. Lower the cap in `plan.host_zoom` if the
  webcam is low resolution.
- **A host close-up shows the reacted video's banner:** with the webcam in a bottom corner, the close-up also
  takes in part of the lower-third banner. That's expected; the crop can't move past the frame edge.
- **Captions show a wrong word:** add it to the cut's `caption_fixes` (single words or phrases) and re-render.
  Only the pieces you delete re-render. For hard audio, `CLIPIT_CAPTION_MODEL=medium` transcribes better but
  about 3x slower.
- **Effects feel like too much:** switch them off in run.json `pro` (`"sfx": false`, `"camera": false`,
  `"cards": false`). The budgets (one whip per 40 s, one reveal per 20 s) are in `plan.pro_camera`.
- **Render is slow:** the pro layer costs about 1.4x the content duration on 2 cores. Motion-blurred frames cost
  the most, but there are only a few of them.
- **A thumbnail cutout has a piece of someone else, or misses hair:** the matting keeps the silhouette connected
  to the chosen face. Pick a frame where the person stands apart, or recommend design A for that cut.
- **A cutout's body ends in a flat edge:** it's extended to the bottom of the canvas automatically (frame bottom
  or a trimmed banner). The extension sits under the gradient and the text.
- **Thumbnail text came out small:** the text is capped so it never covers faces. Shorten it (2-5 words); don't
  work around the cap.
- **Design P is missing from the sheet:** run.json has no `profile`, or `toolkit/patterns/<profile>.json` doesn't
  exist. Add the profile to run.json, or create the pattern (copy `esquerda_em_cortes.json` and adapt it).
- **YouTube stays blank in the browser:** the pane is hidden and the page hasn't drawn. Take a tiny screenshot to
  wake it and retry after a few seconds. If it never draws, use the titles and views from `react_refs.sh`.
- **A toolkit file didn't change after a commit:** the same staged path was committed twice. Copy it under a new
  name, commit again, and check md5.

- **yt-dlp "No supported JavaScript runtime":** the scripts already pass `--js-runtimes node`. Update with
  `pip3 install --user -U yt-dlp`.
- **The transcriber gets killed:** that's out of memory. It already works in 10-minute chunks; just re-run it,
  since it resumes.
- **Stage times out:** the chunk is too big or several were staged at once. Stage one 190 MB chunk per call.
- **A cut's faces are tiny everywhere (screen-share react):** close-ups fall back to the host's webcam box;
  without a live face the shot stays wide (never a zoom on the frame centre). That's expected.
- **Too many wide shots:** the plan log prints `N static-face rejections`. A high count with a playing video
  means `LIVE_DIFF` (2.5) is too strict for that source; real faces measure 5-35 and still images 0.3-1.6.
- **The host talks over a frozen picture without his close-up:** the pause wasn't detected. `PAUSED_DIFF` is
  1.0; paused video measures 0.03-0.4 and playing video 2.5-15. A busy chat that wasn't recognised as chat
  can push a paused picture over the limit. The plan log shows the host webcam it found and how many shots
  went to him.
- **Too much or too little shake detected:** the `thr` in `analyze.detect_shake` is 0.6 px at 256 px wide. Only
  global motion counts.