<p align="center">
  <h1 align="center">dsh-plugin-roundtable</h1>
  <p align="center">Turn one DeepSeek Harness session into a visual, debatable, decision-ready round-table meeting.</p>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/DeepSeek%20Harness-plugin-202724" alt="DeepSeek Harness plugin">
<img src="https://img.shields.io/badge/version-v1.0.0--rc.20-blue" alt="v1.0.0-rc.20">
  <img src="https://img.shields.io/badge/host-0.4.0--rc.2-202724" alt="Harness 0.4.0-rc.2">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license">
</p>

**English** | [中文](README.zh.md)

<!-- Hero image placeholder: put a screenshot of the "RoundTable" tab into docs/screenshot.png and enable the line below -->
<!-- <p align="center"><img src="docs/screenshot.png" alt="RoundTable topology" width="720"></p> -->

## In one sentence

> You only bring the topic. DeepSeek becomes the captain: it brings up a ring of expert nodes on the topology canvas, organizes collaboration with directed edges, merges everything through an aggregation gateway, and hands the decision back to you when there is a real disagreement.

## Features

### Meeting organization
| Capability | Description |
| --- | --- |
| **Captain on the left, round table on the right** | The session view gains a "RoundTable" tab: a captain anchor on the left, expert nodes in a ring on the right, an aggregation gateway in the middle, and directed arrows on every edge. The whole meeting is visualized live. |
| **Durable subagent experts** | Every expert is an independent, resumable subagent that joins with the *Global Charter* (goal / role boundary / collaboration protocol / safety red lines) and can be pinned to a different vendor model. |
| **Visual edges** | Hover a node and drag the "+" to pull an edge; right-click an edge to switch one-way/bidirectional or delete it; a bidirectional channel shows an arrow on both ends. |
| **Vendor logo avatars** | Expert avatars show the real vendor logo (DeepSeek / GLM / z.ai / Gemini / Claude / Kimi / MiniMax / Qwen). Unknown vendors fall back to "brand color block + initials". You can replace the images under `src/client/assets/logos/`, rerun `node scripts/generate-logos.mjs`, and rebuild. |
| **Breathing status light** | While an expert works, the node edge pulses — pure CSS feedback that costs zero tokens. |
| **Canvas legend (per-mode meaning)** | The top-left of the canvas states "how to read this diagram in the current mode": captain-led = one-at-a-time dispatch, egalitarian = experts debate directly, red team = find flaws only; auto-generated skeleton channels are marked "dashed = skeleton channel, not real traffic". The same diagram means different things in the three modes, so putting the legend on the canvas is deliberate — without it users would read it as a control-flow path diagram. **The legend has a close button** (the closed state is persisted in global preferences and stays closed after refresh); reopen it any time under Settings → "Canvas legend" — closing must remain reversible, otherwise "delete" would be a one-way operation. |
| **Truthful node status** | Nodes show the real status of their durable subagent: **working / idle / ready / not woken / host offline / exited** (hover for the full explanation). It deliberately does **not** invent "done / failed" — a subagent that finished a turn is idle and can be woken again, so calling it "finished" would be wrong. Labels are deliberately short: nodes are only 68px wide and long labels wrap or overflow the circular card (`ready (resumable)` once broke exactly this way), so the semantic detail lives in the hover tooltip and the label itself is forced to a single line with an ellipsis. |

### Collaboration and debate
| Capability | Description |
| --- | --- |
| **Two collaboration modes + red-team mode** | "Captain-led" relays everything through the captain; "egalitarian" lets experts debate directly and mutes the meeting automatically when the budget runs out; "adversarial" makes experts attack a settled plan only. Switch in Settings; egalitarian mode requires explicit safety limits. |
| **Aggregation gateway** | Every utterance is merged deterministically and structurally; the captain pulls the digest with one call, so its context is not drowned by ten reports. |
| **Proxy thinking** | Black-box worker models (video/image generation, etc.) also get a transparent reasoning chain: the director model writes `[DeepSeek proxy thinking]` first and then translates the parameters; the UI marks `[rendering]` throughout. |
| **Human decision card** | When experts disagree or a call must be made, the captain opens a decision, the meeting pauses, and you pick option A / B or type your own answer. |

### Adversarial review (Crossfire)
| Capability | Description |
| --- | --- |
| **Full review flow** | Settled plan → `roundtable_start_review` records "question + plan" (first pass = reviewPass 1) → red-team experts are spawned (find flaws only, offer no replacement) → `roundtable_collect_review` collects viewpoints → the Web review modal opens automatically. |
| **Per-viewpoint tri-state adjudication** | Each viewpoint is its own card and can be "endorse / reject / clear" independently (tri-state, endorse can be cleared); **rejecting requires a reason** (C2: submitting without one fails, and the reason is recorded as a user-action so the captain can respond item by item). Only "endorse" counts toward the endorsed total; endorsed defects go into the next revision. |
| **Graded evidence per viewpoint** | Splitting assigns evidence by type (C1): code/bug defects carry **reproduction steps** (`repro`), design defects carry an **argument chain** (`argument`, no fabricated repro required); the viewpoint card renders an evidence badge per type. |
| **Closed-loop re-review (up to 3 passes)** | After the user adjudicates and the captain revises, `roundtable_finish_review` closes the pass (writes `done` plus a revision note); starting again opens the next pass (reviewPass+1) that only checks whether the previously endorsed defects were fixed. `maxReviewPass=3` (first pass + at most 2 re-reviews); going beyond requires explicit user approval (C3, so no infinite loop). |
| **Impact overview** | The review modal header shows endorsed / rejected / unadjudicated counts; when endorsed ≥ 3 it suggests "consider renegotiating the plan" (C4). |
| **Markdown export** | `roundtable_export_review` renders every pass / viewpoint / adjudication / reject reason / revision note into one deliverable (C5) you can archive or paste into a GitHub issue. |
| **Automatic viewpoint splitting** | One expert utterance is split into multiple independent viewpoints, each with a dimension tag, a quote, an index, and evidence. The LLM splitter is tried first; when it fails it falls back to local splitting by "viewpoint N" sections (zero tokens, so nothing gets mashed together). |

### Cost and state
| Capability | Description |
| --- | --- |
| **Activity-turn + text-estimate circuit breaker** | Two quotas: **activity turns** (every recorded speech, direct message or proxy-thinking entry counts as 1 — expert-to-expert chatter cannot bypass the cap) and a **spoken-text token estimate** (≈0.6 token per CJK character). Exceeding either mutes the meeting; the captain can top up or export and finish. ⚠️ The token number **excludes** system prompt, expert personas, history, and tool-call overhead — **it is not the bill**; use provider limits for hard cost control. |
| **Answer limits** | Per-round expert output cap (model `max_tokens`) plus a maximum number of opinions per round; expert prompts also embed brevity rules (answer only what is relevant / no hypotheticals / no unrelated examples / no rhetoric). |
| **Anonymous feedback loop** | After a meeting ends, a one-key usefulness question plus an optional "what was the worst friction" note (E1); aggregated anonymously into a workspace-level `feedback.jsonl` (E3: only mode/model/rounds/tokens/timestamp plus what the user typed; never the conversation). View / clear / turn off in Settings (E4). |
| **Knowledge-base digest cache** | Each KB file the captain reads is recorded as a digest keyed by `path + size + mtimeMs` (`kb-digest.json`); `roundtable_status` marks `[HIT]` / `[STALE]`, so a hit is not read again — eliminating the double cost of "captain reads it, then every expert reads it". The cache itself costs no tokens and evicts the oldest entry beyond 50. |
| **Persistence** | Meeting state is written under `<workspace>/.roundtable/<meetingId>/` (meeting.json + transcript.jsonl + review.json + user-actions.jsonl + kb-digest.json), so the topology and history survive a restart; `roundtable_export_meeting` writes an additional export.md. |

### Meeting settings confirmation and Skill integration (v0.2.31)
| Capability | Description |
| --- | --- |
| **Confirm settings before starting** | Every meeting (even a single-expert one) first shows a **settings card**: expert list + collaboration mode + round/token budget + knowledge base + selected skills. The captain only drafts; **the meeting is created after you confirm**. |
| **Revise on the card itself** | Choose "needs changes" and write what to change (e.g. "swap reviewer to zai-coding-cn/glm-5.2, budget down to 5 rounds"); the captain updates the draft and **shows the card again**, labeled "updated per your feedback" with the changes listed at the top. |
| **Skill selection** | The skill list on the card comes from DSH's native `ctx.skills` (directory discovery, not invented by the plugin). Put a skill under `<workspace>/.dsh/skills/`, `<workspace>/.agents/skills/`, or `<DSH_HOME>/skills/` and it appears; the selection is recorded in meeting state and shown in the "Selected skills" panel on the right. |
| **Two delivery modes** | Switchable in Settings: **captain relay** (the captain reads the body and forwards what is needed — cheaper, more predictable) or **experts call it directly** (experts load it themselves with the native `skill` tool — more autonomous, but each reads it once). The choice is frozen when the meeting is created, and expert personas are told which skills exist and how to use them. |

### Table-based pre-flight card and expert prompts (v1.0.0-rc.8)
| Change | Description |
| --- | --- |
| **Two tables** | The confirmation card is now exactly two Markdown tables: "Meeting settings" + "Experts (# / key / role / model / prompt)", replacing the previous line-by-line list. |
| **Inherited model is visible** | When an expert has no explicit route, the card shows "inherit captain (provider/model)" instead of just "inherit captain". |
| **Expert prompt takes effect** | `experts[].prompt` → `roundtable_add_node`'s `prompt` → `MeetingNode.expertPrompt` → the "Expert addendum" section of the persona; it narrows expertise only, never the charter red lines, and leaves the persona byte-identical when empty. |
| **Revision echo** | Re-shown cards are titled "updated per your feedback" and list the changes at the top; when there are none, the captain honestly writes "no specific change was noted". |
| **Unified buttons** | "Confirm and start" / "Needs changes", matching Crossfire. |

### Sidebar entry and global panel (v1.0.0-rc.10)
| Change | Description |
| --- | --- |
| **Sidebar entry** | A new "RoundTable" item in the left navigation (same group as "Plugins / Scheduled tasks"). It opens a read-only global panel: filter by workspace at the top, all meetings on the left, the same topology view on the right. |
| **Two entries, independent switches** | Settings → RoundTable → "UI entries": the sidebar entry and the session-tab entry are both on by default and can be both off / only one on; saving takes effect immediately. |
| **Read-only boundary** | The global panel offers no delete / export / jump-to-conversation; clicking a meeting only switches the right-hand view, and meetings still run inside the conversation. |

### Role presets, full-meeting export, and digest cache (v0.2.35)
| Capability | Description |
| --- | --- |
| **Build your own role presets** | Settings → RoundTable → "Role presets" lets you create templates (name + role description required, model optional = inherit captain) with create / edit / delete. **The plugin ships no built-in roles**; presets are global preferences and changing them never affects existing meetings. |
| **Full-meeting export** | `roundtable_export_meeting` renders the entire meeting (metadata header / topic / expert roster / decision log / round-by-round utterances / review record / user adjustments) into Markdown **and writes `<meetingDir>/export.md`**, ready to archive or paste into an issue; in-progress meetings can be exported too (the header marks a "snapshot"). |
| **Single source for the version** | Export headers read `PLUGIN_VERSION` from `src/version.ts` — a hardcoded `v0.2.21` once leaked into deliverables; `test/version.test.mjs` now fails when it differs from `package.json`. |
| **Unified atomic writes** | Writes and clears of `user-actions.jsonl` / `feedback.jsonl` share one "same-directory tmp + rename" atomic path and one serial lock with UI appends; when clearing finds a malformed line it **returns a `malformed` count** that the captain must report honestly instead of silently dropping the action. |

### Roster presets (apply several experts at once)

| Capability | Description |
| --- | --- |
| **Build your own rosters** | Settings → RoundTable → "Roster presets" saves a common combination as one roster (name + members, each with expert key, role, model). Again, **no built-in rosters are shipped**. |
| **One-click apply from the right panel** | Select a roster in the expert panel and its members are queued **one by one**; the captain calls `roundtable_add_node` as usual next round. Keys that already exist or are already queued are skipped **and reported honestly**, never silently overwritten. |
| **The boundary is pinned in types** | A roster answers only "**who attends**": no node order, no edges, no dependencies or branches. It is therefore a different concept from a "meeting template / flowchart" — that boundary was a defect endorsed by a red-team review (templates and role presets were conflated) and is now pinned by both types and copy. |

### UI reliability fixes (v0.2.36)
| Fix | Description |
| --- | --- |
| **Tabs/settings page no longer vanish entirely** | The plugin once listed **optional** capabilities in cordis `inject` — but `inject` is a load gate (there is no such thing as optional injection), so one missing service prevented the whole plugin from loading: tools, data routes, GUI tab, and settings page all disappeared **without an error**. It now injects only genuinely required services; optional capabilities (skill directory, user questions, the connection fallback transport) are read lazily via `ctx.get(...)`. **Host-side changes require restarting DSH.** |
| **Crashes are no longer silent** | DSH silently drops a slot entry whose render throws (correct isolation, but the user only sees "the tab is gone"). Both UI entries are now wrapped in error boundaries: a crash renders a readable error panel plus the full console stack, ready to paste into an issue. **Client changes take effect on page refresh.** |
| **Regression gate** | `test/inject.test.mjs` asserts both invariants against the **build output** (including "both entries must still register when there is no connection service"), so a stale build necessarily fails. |

### Visuals and layout (v1.0.0-rc.4)
| Change | Description |
| --- | --- |
| **Light grouping in settings** | Deliberately **no cards**: groups use "thin rule + group title" so they don't clash with Crossfire's card language. Controls are uniformly 32px high / 8px radius / 320 wide; panel toggles use an equal-width grid. |
| **Readable topology node names** | The shared `expert-` prefix is stripped for display and two lines are allowed (`expert-lifecycle` → `lifecycle`); the full key is still available via the hover `title`. |
| **Readable edges** | Expert-to-expert edges moved from the lowest-contrast border color to the secondary text color, 1.6px wide with round caps. |
| **Right panel** | Panel titles use the body text color with letter spacing, content padding is larger, and panel gaps are 12px. |
| **Section icons** | Each settings group title gets a 16×16 inline SVG icon (zero dependencies, inherits the theme color). |

### UI operations
| Capability | Description |
| --- | --- |
| **Expert management UI** | The right panel's "+" adds/removes experts and picks a vendor from the model dropdown; changes are recorded in `user-actions.jsonl` and executed by the captain next round, keeping the UI and the captain's model of the meeting in sync. |
| **One-click role preset fill** | The expert form gains a "Role preset" dropdown: selecting one fills in the role description and provider/model (you still supply the expert key). When there are no presets it points you to the settings page. |
| **Right panel visibility** | Settings → RoundTable → "Right panel visibility": **lit circle = shown, dim = hidden** (experts / assignments / knowledge base / selected skills / transcript / review record / deliverables). Turning off panels you rarely use shortens the right column immediately (the topology page itself shows no popups, keeping it clean). |
| **Knowledge base (browse mode)** | Enter a folder path and it lists files and formats; when experts need material the captain reads and forwards it on demand, never bulk-copying the library, avoiding double token cost. |
| **Delete meeting** | One-click delete from the right panel (confirmation dialog + physical disk deletion + cleanup of expert subagents). |
| **Cross-session switch** | Settings can show only meetings from the current conversation, or every meeting in the workspace. |

## Install (one minute)

> [!NOTE]
> Requires [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (**0.4.0-rc.2+**) to be installed.
>
> The authoritative version coordinates live in `package.json`: plugin `1.0.0-rc.20`, host baseline `0.4.0-rc.2`.
> The last **breaking** host changes:
> - `0.2.0-rc.2`: `settings` was refactored into `SettingsForms` (plugins can no longer register their own config namespace → preferences became self-managed; `MessageSourceMap` dropped the catch-all `plugin` kind → this plugin declares its own `roundtable` kind).
> - `0.2.1`: the subagent contract `startContinuable` became `startActivation` (persona folded into the first prompt).
> - `0.2.2-rc.5`: the `startActivation` spec was flattened.
> - **`0.2.3-alpha.4` (adapted in v1.0.0-rc.17)**: local subagent providers declare `continuable: true` (removing `prepareContinuable()`); `subagents.listChildren()` became `listDescendants()`; `interruptByParent` became `interruptByUser`; host packages now require `cordis ~4.2.1`. Older hosts are no longer supported.
> - **`0.4.0-rc.2` (adapted in v1.0.0-rc.20)**: `Workspace.path` was removed (use `environments.mainDirectory(defaultEnvironmentId)`); `connection.requestRejection()` was removed (Web routes now use the host `auth` policy / `webserver/authorize`); `agent/request-error` became `agent/request-finish`; `MessageSourceMap` declarations moved to `@deepseek-ai/dsh-llm/types`; Connection RPC failures require `error.details`; host packages now require `cordis ~4.3.0`.

```sh
dsh plugin --profile web add @y9931666/dsh-plugin-roundtable@next
```

After installing, **restart DSH** (close the window → start again) → refresh the Web UI → Settings → RoundTable should show the defaults.

> [!IMPORTANT]
> **The package name is `@y9931666/...`, not the historical `@huanlin/...`.** The author's npm account is
> `y9931666`, while the `@huanlin` scope belongs to **another user** (who also publishes DSH plugins).
> Any install command for `@huanlin/dsh-plugin-roundtable` in historical release notes is unusable.
>
> **This release is a prerelease (`1.0.0-rc.12`), so install it with `@next`.** npm does not move the `latest`
> tag for versions with a prerelease suffix, so `dsh plugin add @y9931666/dsh-plugin-roundtable` may fetch an old
> version or fail with "not found"; `@next` is the stable entry point for this plugin's prereleases. Only after a
> stable release can `@next` be omitted.

**Build from source** (use this when changing the source; installs the local directory by link):

```sh
git clone https://github.com/9931666/dsh-plugin-roundtable
cd dsh-plugin-roundtable
pnpm install
pnpm build
dsh plugin --profile web add .
```

After installing, **restart DSH** (close the window → start again) → refresh the Web UI → Settings → RoundTable should show the defaults.

**Upgrading from an older version**: the host must first be on **0.4.0-rc.2**; then `git pull && pnpm install && pnpm build` and restart DSH. Historical meeting data (`.roundtable/`) keeps its format and can be reused as-is; meetings carried over from much older versions (0.1.x-era hosts) are best exported first for archival.

> ⚠️ **Preferences moved**: from the host `settings.yaml` `roundtable` namespace to
> `<DSH_HOME>/roundtable/preferences.json`. Values in the old namespace are **not migrated automatically**;
> just set them once under Settings → RoundTable (it works without setting them; defaults match the old version).

### Update to the latest

```sh
git pull && pnpm build
```

The plugin is mounted on the local directory via `link:`, so **restart DSH** after rebuilding. Then refresh the Web UI and start a meeting in natural language:

> Start a round-table meeting to review the v0.5 architecture plan, with one expert each for performance, security, and cost, and give me a summary report at the end.

Or request egalitarian debate:

> Run a debate in egalitarian mode on "monolith vs microservices"; each expert may rebut the others, at most 3 rounds, then let me decide.

Or start a red-team review:

> The plan is final. Start an adversarial review and bring in two red-team experts to find flaws.

## Using the UI

- **Only the left meeting list collapses**: the global panel has two columns — the left rail holds the collapse button plus the RoundTable title block above the meeting list; the main area has a **single title row** carrying the meeting name, mode/status badges and round count together with the workspace filter, refresh and delete-meeting buttons on the right (the name ellipsizes first; the buttons never wrap); the topology canvas and the always-present info rail sit below. Spacing follows one 16px scale. The toggle uses DSH's split-panel sidebar glyph and exposes `aria-expanded` / `aria-controls` and a visible focus ring. When collapsed the **whole left rail is not rendered (no narrow strip or divider)**; a **RoundTable logo leads the title row as the reopen button** (`aria-controls="roundtable-meeting-list"`). This is per-page layout state only (no settings write, no data/selection change). **The right info rail is where users read most material and stays permanent — no collapse toggle** (individual panels can still be hidden from Settings). The right **Experts** card lists name + status only; full roles live in the expandable **Roles** card to avoid duplicate truncated text, and meeting names in the left list can use two lines.
- **Chat**: just trigger it in natural language (e.g. "start a round-table meeting about X", "have a few experts debate Y", "use RoundTable to decide Z"). **This plugin does not provide a `/roundtable` slash command** — the V1 spec listed it, but it was never implemented, this version explicitly does not do it, and it is no longer promised.
- **"RoundTable" tab**: switch at the top of the session view for a live topology, budget progress, and the gateway digest; drag edges, right-click to change direction.
- **Settings page**: Settings → RoundTable to configure the default collaboration mode, default budget, expert answer limits, skill delivery, right-panel visibility, and **your own role presets**.

## Collaboration modes

| | Captain-led `orchestrated` | Egalitarian `egalitarian` | Adversarial `redteam` |
| --- | --- | --- | --- |
| Captain's role | Decides who speaks, relays points, arbitrates meaning | Deals cards + keeps time + judges | Records the question and plan, collects red-team viewpoints |
| Between experts | Everything goes through the captain | Direct messages, experts debate each other | Everything goes through the captain |
| Meaning of an edge | Declares a collaboration relationship | A channel that allows messages | Declares a collaboration relationship |
| How it ends | Captain judges it done | Round/token budget exceeded → auto-muted | Captain judges it done |

Choosing "egalitarian" shows a safety-limit dialog (max rounds, max tokens); exceeding it mutes and pauses the meeting. Choosing "adversarial" appends the red-team protocol to the charter (find flaws only, no replacement plans).

## Configuration

Defaults work out of the box. A profile can override:

```yaml
- id: roundtable
  config:
    stateDir: .roundtable        # meeting state directory (under the workspace)
    memberProvider: spawn        # expert-node subagent backend (spawn / fork)
    maxNodes: 8                  # max experts per meeting
    defaultMode: orchestrated    # default collaboration mode
    memberMaxDepth: 1            # max re-delegation depth for experts
    promptSectionOrder: 116      # order of the usage-policy prompt section
```

Runtime preferences (default mode and budget, expert answer limits) are edited under Settings → RoundTable and persisted to **`<DSH_HOME>/roundtable/preferences.json`** (self-managed — since host `0.2.0-rc.2` the `settings` service no longer accepts plugin config namespaces, see [`release-notes/v1.0.0-rc.2.md`](release-notes/v1.0.0-rc.2.md)):

| Preference | Default | Description |
| --- | --- | --- |
| Default collaboration mode | `orchestrated` | Captain-led / egalitarian / adversarial |
| Max rounds / max tokens | 10 / 200000 | Meeting budget; exceeding it mutes |
| Cross-session switch | On | Only the current conversation's meetings / all |
| **Expert output cap per round (tokens)** | 0 (unlimited) | Expert model `max_tokens` |
| **Max opinions per expert per round** | 0 (unlimited) | Expert prompt constraint |
| **Feedback switch** | On | Whether to ask the one-key usefulness question after a meeting (off = never ask again) |
| **Skill delivery** | Captain relay `relay` | Skills read and forwarded by the captain / experts load them with the `skill` tool themselves (`direct`) |

## Tool reference (model-visible protocol)

| Tool | Purpose |
| --- | --- |
| `roundtable_plan_meeting` | **First step of a meeting**: emits the draft settings card (two Markdown tables: meeting settings + experts, with an optional expert prompt), blocking until the user confirms; returns `approved` (confirm and start) / `revise` (with the user's feedback and `changes`, then re-shows the card). **It does not create a meeting.** |
| `roundtable_create` | Creates the meeting; the caller becomes the captain (since v0.2.31 it accepts `kb_path` / `skills` / `skill_delivery` and creates with the values confirmed on the card) |
| `roundtable_add_node` / `remove_node` | Add/remove expert nodes (resumable subagent + charter persona); `add_node` optionally takes `reasoning_effort` (values defined by the model's capabilities; omitted = inherit the captain) and `prompt` (expert addendum: narrows expertise only, never the charter red lines) |
| `roundtable_connect` / `disconnect` | Create/remove edges (one-way / bidirectional) |
| `roundtable_speak` | Writes an utterance into the meeting record (optionally addressed; unaddressed goes to the gateway) |
| `roundtable_send_message` | Direct message. Captain↔expert and expert→aggregator are system channels. In **egalitarian** mode an expert can message another expert **only if a matching edge exists** (forward = from→to only; bidirectional = both ways). Orchestrated/redteam keep expert-to-expert traffic off. |
| `roundtable_summarize` | Pulls the structured aggregation-gateway digest |
| `roundtable_request_decision` | Pauses the meeting and requests a human decision |
| `roundtable_status` | Full meeting view (node activity, edges, budget, pending decisions, pending user actions, **KB cache hit/stale**) |
| `roundtable_actions_clear` | Clears the user's pending action record (after the captain executed UI changes); returns `{cleared, malformed}` where `malformed > 0` means some action was lost to a bad line and must be reported |
| `roundtable_set_budget` | Adjust the budget / unmute |
| `roundtable_proxy_think` | Proxy thinking: the director prefaces a black-box model with reasoning and translates parameters |
| `roundtable_start_review` | Starts an adversarial review: records the user's question and the captain's plan (first pass reviewPass=1; calling again after a `done` pass starts a new re-review, capped at maxReviewPass=3, beyond which `user_approved_extra_pass=true` is required) |
| `roundtable_collect_review` | Collects red-team utterances into viewpoints (LLM split with evidence grading, local fallback) and opens the review modal |
| `roundtable_finish_review` | Closes the current review pass (→ done) with a revision note; the closed-loop re-review continues from here |
| `roundtable_export_review` | Exports the full review record (passes / viewpoints / adjudications / reject reasons / revision notes) as a Markdown deliverable |
| `roundtable_export_meeting` | `format="brief"` (default) renders the one-page **decision brief** (adopted decisions with decider/reason, open/rejected/parked claims, human decisions, dissent, next actions, reading caveats) to `<meetingDir>/export-brief.md`. `format="full"` keeps the complete archive at `export.md` (metadata, decisions, every utterance, review, user adjustments). `save: false` returns text only. |
| `roundtable_kb_digest` | Records a digest of a knowledge-base file (the plugin `stat`s `size`/`mtime` itself as the invalidation key); the next `roundtable_status` shows `[HIT]` so it can be reused instead of re-read |
| `roundtable_close` | Ends the meeting (the record is kept) |

## Boundaries and caveats

- **One captain can run one active meeting at a time**: call `roundtable_close` before starting a new one.
- **Experts are turn-based subagents**: wake with a message → work one full round → idle. "Debate" is message-driven asynchronous turn-taking, not real-time concurrency.
- **A subagent's final reply cannot be read directly by the program**: experts must write their output via `roundtable_speak` into the meeting record, and the gateway and captain read from the record. This is a protocol constraint, not a bug.
- **The settings card has no rich form**: native `userQuestions` only offers "a list of options + one free-text box", so "change anything" is implemented via **free text + rebuild-and-re-confirm** (write the change → the captain re-emits the draft) rather than a form; point-and-click editors are a later version.
- **Skills are discovered natively by DSH**: the plugin never imports anything; it reads the `ctx.skills` list and body. Importing = dropping a skill file into the official directory. If the host has no skill service, the card's list is empty and `direct` mode degrades to "do not call the `skill` tool", while the plugin keeps working.
- **The meeting's selected skills are frozen at creation**: you cannot change them mid-meeting; when new material is needed, use the `relay` path so the captain forwards it.
- **Human decisions depend on the `userQuestions` service** (included in the standard Web profile); without it the decision feature is unavailable and the settings card returns `decision="unavailable"` so the captain can confirm in text instead.
- **State is file-level persisted**: operations are serialized within one DSH process; **multiple processes editing the same meeting are not guaranteed consistent**, so do not open the same meeting in several DSH instances.
- **Deleting a meeting = deleting the whole `.roundtable/<id>/` directory**: irreversible; confirm before deleting.
- **Third-party models must be specified explicitly**: when bringing in zai / GLM experts, state the provider/model in the UI dropdown or message (e.g. `zai/glm-5.2`), otherwise routing may fail or the model may differ.

### Known limitations (iterating)

| Limitation | Impact | Status |
| --- | --- | --- |
| **Cross-session privilege gap (A1)** | The RPC channel (`connection` plus the plugin's own web routes) **does not expose the caller's session identity**, so another session in the same process that knows a meeting id could in theory call that meeting's read/write endpoints (change edges, change the KB path, adjudicate, queue expert changes). The existing defense is "meeting ownership check + state-machine check", **not identity**. | **Accepted for this version**: no practical impact for single-user / single-workspace use. When sharing one DSH instance with others, or not trusting other sessions in it, treat the instance as one trust domain. Fully tightening this requires the host `connection` to expose the caller's identity — a later version. |
| Host-side concurrent write race | When plugin lifecycle events (stop/dispose) overlap meeting file writes, interleaved writes / lost lines are theoretically possible | Known risk deferred; meeting-level writes are already serialized by `withMeetingLock` within one process, so normal use should not trigger it |

> **Fixed in v0.2.35** (the former "known limitation"): clearing `user-actions` used to be a non-atomic truncate — a crash or an interleaving append from the UI could leave half a JSON line, and the reader **silently skipped** it, so that user action vanished forever with nobody aware. Appends and clears now share one serial lock and the "same-directory tmp + rename" atomic write; if a bad line really is found while clearing, it is exposed via the `malformed` return value and the captain must report it honestly.

## Review and feedback design (v0.2.2)

- **Closed-loop re-review**: `maxReviewPass=3` (first pass + at most 2 re-reviews). After each round of adjudication the captain revises the plan and calls `roundtable_finish_review` (with a revision note); a re-review only checks whether the previously endorsed defects were fixed. Exceeding 3 passes requires explicit user consent (`user_approved_extra_pass=true`), otherwise it is refused — no infinite loops.
- **Rejecting requires a reason**: the front end asks for a reason before rejecting; leaving it empty fails. The reason travels back with the user-action so the captain can answer "why rejected" item by item when revising.
- **Feedback privacy boundary**: `feedback.jsonl` contains only the collaboration mode, expert provider/model, rounds/tokens, timestamp, and what the user chose to write — **never any conversation or utterance content**. Consider adding it to the workspace `.gitignore`; it can be cleared or the prompt turned off any time from Settings.

## Development

```sh
pnpm install
pnpm typecheck    # both sides: host (tsconfig.json) + client (tsconfig.client.json)
pnpm test         # zero-dependency node --test: Node 24 strips types natively and imports src/*.ts directly
pnpm build        # typecheck + tsdown (lib/index.js + lib/client.js) + both .d.ts
pnpm test:inline  # same, but in one process (no child processes / no pipes)
node scripts/generate-logos.mjs   # rerun after replacing images under src/client/assets/logos/, then pnpm build
```

> `pnpm test` uses Node's standard test runner (one child process per test file). In environments that **forbid child-process pipes** (such as the DSH sandbox) it fails with `spawn EPERM` — that is an environment limit, not a test failure; use `pnpm test:inline` instead (requires Node ≥ 22.8).

### Engineering gates

```sh
pnpm compatibility   # host support matrix consistency: matrix / devDeps / peer / source capability list
pnpm verify:package  # release gate: files, entry points, .ts leftovers, README version badge matching package.json
pnpm doctor          # read-only diagnostics: host and plugin versions, mixed installs, cordis instance identity
pnpm release         # release guard: channel decision, anti-latest-regression, latest-stall notice, artifact SHA-256 (does not publish)
pnpm guard:lockfile  # every @deepseek-ai/* dependency matches between pnpm-lock.yaml and package.json
pnpm publish:guard   # chains all of the above: lockfile → compatibility → verify:package --strict → release
```

> `publish:guard` **does not include** `pnpm test` or `pnpm typecheck`. Run those two yourself before releasing
> (or remember: CI's `npm publish` rebuilds artifacts at `pnpm install --frozen-lockfile`, but does not run tests).
> `guard:lockfile` blocks exactly "stale lock → CI's frozen-lockfile fails", which once silently broke the whole
> publishing channel.

**The host baseline is the single source of truth**: `compatibility.json`'s `recommendedHost` decides which
version `package.json`'s devDependencies must point to — that decides which **type** version users get after
`pnpm install`. Change all four places together when bumping the baseline; `pnpm compatibility` verifies it.

**Fixed steps after a host upgrade** (see [`docs/host-contract.md`](docs/host-contract.md) for details):

1. Change `compatibility.json`'s `recommendedHost` and `package.json`'s `roundtable.hostBaseline`;
2. Sync devDependencies to that version and `pnpm install`;
3. `pnpm typecheck && pnpm test`;
4. `pnpm doctor` — **check mixed installs and cordis identity first**, before suspecting API breakage;
5. `pnpm compatibility && pnpm verify:package`;
6. Rebuild `lib/`; **host-half changes require restarting DSH**.

> ⚠️ **cordis must be the same physical copy**. When the host and the plugin each carry a copy of
> `@deepseek-ai/cordis`, TypeScript treats them as two modules, `declare module` Context merging fails, and you
> get a wall of `Property 'subagents' does not exist on type 'Context'` at compile time. That is **not** API
> breakage — `pnpm doctor` tells you whether it is a mixed install.

### Publishing (npm + GitHub Release)

> **This plugin is distributed via npm** as `@y9931666/dsh-plugin-roundtable`; GitHub Releases are published
> alongside for archival and notification.

```sh
pnpm build && pnpm publish:guard                     # all green before publishing
npm publish --tag next                               # prereleases must pass the tag explicitly (npm 11+ no longer infers it)
git tag v<version> && git push origin v<version>     # GitHub Release trigger
```

- **Channel rules and this project's policy**: any version with `-` (`1.0.0-rc.N`) always goes to `next`; only
  stable versions go to `latest`. **No stable release before the official one**, so it is always `--tag next`.
  CI (`.github/workflows/publish.yml`) computes the tag from the version suffix the same way `release.mjs` does.
- `scripts/release.mjs` only **snapshots the artifact**: channel decision, anti-latest-regression, **latest-stall
  notice**, artifact SHA-256, and a candidate `.tgz` (written to the system temp directory). It **never calls npm
  and never publishes for you** — the `npm publish` step is always done explicitly by a human.
- **Build before publishing**: `lib/` is not in git (`.gitignore` excludes it) and `npm publish` packs whatever
  `lib/` is on your disk. Forgetting `pnpm build` ships the previous build.
- **To make the default install follow a prerelease**: `npm dist-tag add @y9931666/dsh-plugin-roundtable@<version> latest`.
  Without it, `latest` stays on the old version and plugin markets that read `dist-tags.latest` keep showing the old one.
- Users install the prerelease with `@next`: `dsh plugin --profile web add @y9931666/dsh-plugin-roundtable@next`.
- If `pnpm install` fails locally with `ERR_SQLITE_ERROR / unable to open database file`, that is an unusable pnpm
  store database (not a dependency problem): switch to a writable store path, or reinstall on a machine where pnpm
  works and sync `node_modules`. In that state you can still run `scripts/*.mjs` directly (they do not need pnpm).

### Uninstall and data cleanup

Uninstalling the plugin **does not** delete your meeting records and preferences. They live in three places; you decide whether to remove them:

| Location | Content | Notes |
|---|---|---|
| `<workspace>/.roundtable/<meeting id>/` | `meeting.json`, `transcript.jsonl` (**full conversation content**), `review.json`, `user-actions.jsonl`, `export.md` | One copy per workspace used; already `.gitignore`d, but **contains sensitive content** — delete by hand when no longer needed |
| `<DSH_HOME>/roundtable/preferences.json` | Default mode, budget defaults, UI entry switches, role/roster presets | Global preferences; removable after uninstall |
| `<workspace>/feedback.jsonl` | Anonymous feedback (rating and optional note) | Workspace-level; removable after uninstall |

The plugin's web routes (`/plugins/dsh-plugin-roundtable/state` and `/rpc`) are registered through `ctx.effect` and
**are removed automatically on uninstall**, so no manual cleanup is needed.

## License

[MIT](./LICENSE)
