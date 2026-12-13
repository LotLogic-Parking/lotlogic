# boot_00: the sensor-puck boot

boot_00 is a second kind of Smart Boot, next to the motor + cam boot (`boots.model = 'motor'`).
It is a passive boot closed with a **combination lock**, carrying a **sensor puck**: GPS, LTE-M,
an accelerometer used as a tamper sensor, and a microphone. The puck never locks or unlocks
anything, so the server never sends it LOCK or UNLOCK.

Schema: `lotlogic-backend/migrations/20261125174817_boot_00_sensor_puck.sql`.
Code: `supabase/functions/boot-report/{index,audio}.ts`, `boot-portal/{index,puck}.ts`,
`boot-pay/index.ts`, `frontend/src/agent/logic.js`, `frontend/src/pages/EnforcementPage.jsx`.

## Lifecycle

| Step | Who | What happens |
|---|---|---|
| Add | LotLogic admin | Enforcement tab → **Add boot**: name, kind (boot_00) and, optionally, the lock's **3-digit combination** (`POST /boot-portal/boot-add` → `boot_provision(label, partner, null, 'boot_00', '482' or null)`). A puck can go on any boot, so the combination can wait until it goes on one (Set combination), or be left unset. The boot joins LotLogic's fleet. The page shows its QR code and, once only, the `PROV` setup line to flash into the puck. The combination is kept in `boot_secrets.combo_code` (service role only). |
| Change combination | Admin or dispatch, boot off a car | Boot page → **Change combination** (`POST /boot-portal/set-combo`), if the lock is ever re-set. |
| Place | Agent | The same four steps as a motor boot, minus "open the boot". The placement is `active` at once (nothing to wait for). It works with or without a combination on file. Without one, the paid motorist's pay page says an agent is on the way (`agent_removes: true`), and the boot page tells the agent to go and take it off. |
| Pay | Motorist | Scans the QR code and pays, as today. `boot_mark_paid` moves it to `release_authorized` and, for a boot_00, queues no UNLOCK. |
| Release | Motorist or agent | The pay page (`GET /boot-pay?code=`) returns `lock: "combination"` and the 3-digit `combo_code` once released (paid, waived or emergency), and stamps `boot_deployments.combo_shown_at` as a record. Dispatch can waive (`POST /unlock` with `waive`); any agent can do an emergency release (no command, logged). |
| Removed | Agent | **Mark removed** (`POST /boot-portal/removed`): placement → `unlocked`, `unlock_transport = 'manual'`. The combination stays the same; scramble the dial. |

Motor-only routes (`/open`, `/store`, `/setup-wifi`) are refused for a boot_00 with a
message saying what to do instead.

## Asleep off a car, listening on one

`boot-report`'s reply to a boot_00 carries `"mode"`: `"listen"` while the boot has an open placement (locking,
active or released), otherwise `"sleep"`. A puck told `sleep` (fw 0xA2+, saved in NVS so a restart keeps it) deep-sleeps
with no microphone, no clips and no tamper alerts, checks in every hour (`STORED_CHECKIN_S`), and checks in early when
it is moved (at most every 15 min) so a fresh placement is seen within minutes. Told `listen`, it goes back to
always-listen with motion and talking triggers. Console `MODE SLEEP|LISTEN` still overrides both.

## The puck's check-in (unchanged protocol)

`POST /boot-report`, same headers, HMAC, `report_seq`, nonce and signed reply as a motor boot
(see the header of `boot-report/index.ts`). For a boot_00:

- **Omit `state`.** The puck has no lock state. The server keeps whatever it had (null).
- `vbat_mv` / `pct`, `gps {lat, lon, age_s}`, `csq`, `rsrp_dbm`, `fw` as usual.
- **Tamper:** set bit 1 of `flags` (value `2`) while the accelerometer says the boot is being
  moved or struck, and clear it when it has been still for a while. The portal shows a Tamper chip from
  that bit (`boot_health.tamper`). Also log a device event `0x60 tamper_motion` (`result` = peak
  acceleration in units of 10 mg) each time it trips, so there is a time-stamped record.
- When a clip finishes recording, log event `0x61 audio_recorded` (`result` = trigger code:
  1 tamper, 2 request, 3 continuous, 0 other).
- Ignore any `cmd` in the reply. None is ever queued for a boot_00.

## Audio upload (puck firmware 0xA1)

The puck listens all the time. On a trigger it keeps a **30 s clip**: 10 s before the trigger and 20 s after,
as 8 kHz IMA-ADPCM in flash (7 clips, oldest overwritten). Triggers:

- **Motion:** the accelerometer saw motion in 5 of the last 30 blocks of 100 ms (event `0x70 motion`).
- **Talking:** sound above -60 dBFS (about 60 dB SPL) for 1 s within 3 s (event `0x72 loud`).

It then logs `0x75 audio_saved` (result = clip & 0xFF), gets a GPS fix, and uploads the clip in chunks
(`0x76 audio_sent` when done). Retriggers wait 10 min after talking and 15 min after motion. After 8 alerts in a
day, clips still record but go up with the next scheduled check-in.

Each chunk is an ordinary signed `POST /boot-report` (the relay forwards only that path, so there is no
`/boot-report/audio`). The body has `audio` instead of `report_seq`:

```
{"nonce":"<32 hex>","fw":161,"audio":{"clip":7,"t":1796040000,"up":5123,"rate":8000,"ba":256,"spb":505,
 "n":11264,"trig":40448,"gain":4,"why":1,"max":-42,"off":4096,"d":"<base64>"}}
```

| Field | Meaning |
|---|---|
| `clip` | Clip number, 1 and up, never reused on this boot. |
| `t` | Unix time of the trigger by the puck's clock; 0 before its first check-in (the server then uses the upload time and sets `clock_known = false`). |
| `rate`, `ba`, `spb` | Sample rate; 256-byte ADPCM blocks of 505 samples (the server refuses anything else). |
| `n` | Clip size in bytes (at most 128 KB). |
| `trig` | Byte offset of the trigger in the clip; the server turns it into `trigger_at_s`. |
| `why` | 1 talking, 2 loud (deep-sleep mode), 3 test, 4 motion. |
| `max` | Loudest 100 ms block at the trigger, dBFS. |
| `off`, `d` | Byte offset of this chunk, and the chunk as base64 of whole 256-byte blocks. |

The reply is signed like a report reply: `{"sig":"…","reply":{"ok":true,"have":8192,"done":false,"nonce":"…"}}`.
`have` is how many bytes the server holds in order from 0, so an interrupted upload resumes there; a chunk sent
twice is stored once. When the clip is whole, `boot-report/audio.ts` decodes it to a volume-normalised 16-bit PCM
WAV (plays in every browser), stores it at `boot-audio/<boot id>/<clip>.wav` (private bucket), writes one
`boot_audio_clips` row (with the placement the boot was on at that moment) and deletes the `boot_audio_chunks`.

Each report also carries `puck.aud` (newest clip) and `puck.aud_q` (clips still to upload).

## Audio in the Enforcement tab

- **Who sees clips:** LotLogic admins see every boot's clips; a team member sees their company's, and a member
  with the driver role only the boots assigned to them (or to nobody), the same rule as the boot list.
- `GET /boot-portal/audio?boot_id=&since=&until=&trigger=&limit=` lists clips newest first with the boot, the
  plate of the placement, and the place: the report GPS fix nearest the trigger (reports up to 10 min after it),
  else where the boot was placed, else the boot's last fix. `uploading` lists pucks whose latest report has
  `puck.aud_q > 0`.
- `POST /boot-portal/audio-url {clip_id, action: play|download}` returns a **5-minute** signed link and first logs
  who asked in `boot_audio_access` (no log row, no link). A download link names the file
  `<boot>_<plate>_<yyyy-mm-dd_hhmmss>_<trigger>.wav` in Charlotte time.
- The page's **Audio** panel (any boot_00 in the list) has filters for boot, dates and trigger, refreshes every
  45 s, and plays each clip from 2 s before the trigger with a marker at `trigger_at_s`. The boot page lists the
  boot's last 20 clips with the same player. No link is fetched until someone presses Play or Download.

## Open items

- **Consent law.** Recording conversations is illegal without everyone's consent in all-party-consent states
  (CA, FL, IL, MD, MA, MT, NH, PA, WA and others). Get legal sign-off per state before turning audio on there,
  and label the puck ("Audio and video monitored").
- **Retention.** Clips are kept until deleted. Decide a retention period (the pilot's data
  policy says 6 months) and add it to housekeeping. `boot_audio_access` rows outlive a deleted clip.
- **Audio on/off per puck.** Only over USB today (`AUDIO ON|OFF`); the puck refuses LTE commands except
  CLEAR_TAMPER and OTA, so a remote switch needs a firmware command plus a toggle on the boot page.
- **On-demand recording.** There is no "record now" button yet. It would be one more command
  code. Add it if the rule above includes requests.
- **Pay page.** The motorist pay page is not in this repo. It must show `combo_code` and
  `return_instructions` when `lock == "combination"`, and not show "waiting for the boot to open".
- **Firmware** for the puck is not in any LotLogic repo yet (it is in `smart-boot-rev6/firmware/sensor_puck`).
  Its events are `0x70`-`0x76` above, not the `0x60`/`0x61` this page first specified. It does set the
  tamper bit (2) in `flags` after motion, movement or a loud sound.
