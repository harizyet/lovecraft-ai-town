# AI Town Simulation

## Overview
A simulated 1920s New England village (3D, with a 2D fallback) where LLM-powered AI agents live, interact, make decisions, and cause real-world consequences. Agents have unrestricted freedom — they can help, harm, steal, kill, build, or destroy. All actions are logged with full causation chains.

**Status**: All planned features and major extensions fully implemented, plus the Three.js 3D renderer, adaptive audio, the narrative director, madness, door-aware pathfinding and a mobile layout. Two runtime dependencies in the front end (Three.js and Phaser); an optional Python save service in `server/`.

## Tech Stack
- **TypeScript 6.0 + Vite 8** — ES modules, fast dev iteration
- **Three.js 0.180** — the primary 3D renderer (`src/rendering3d`), all geometry and textures procedural
- **Phaser 3** — the 2D fallback renderer (baked tile texture, pooled labels, Kenney "Tiny Town" tileset, CC0)
- **WebAudio** — synthesised UI sounds, adaptive score and ambience (`src/audio`), no audio files
- **FastAPI + SQLite save service** (`server/`, Python; optional) — named saves, chronicle storage and export
- **OpenAI-Compatible API** — Remote/Local LLM via HTTP, with guided-JSON structured output (see `main.ts`; override with `?llm=URL`)
- **A\* pathfinding** — 8-way, door-aware, string-pulled (`utils/AStarPathfinder.ts`)

---

## Architecture

### Project Structure
```
ai-town/
├── src/
│   ├── types/
│   │   └── [index.ts](src/types/index.ts)                   # Shared TypeScript interfaces & types (755 lines)
│   ├── world/
│   │   └── [World.ts](src/world/World.ts)                   # Grid generation, buildings & clearance logic (459 lines)
│   ├── agent/
│   │   ├── [Agent.ts](src/agent/Agent.ts)                   # Individual agent parameters, needs, traits, memory (754 lines)
│   │   ├── [AgentManager.ts](src/agent/AgentManager.ts)            # Thin orchestrator: wiring, main loop, snapshot save/restore (1319 lines)
│   │   └── systems/                   # Extracted modular subsystems (12 systems + shared DI interface)
│   │       ├── [RumourSystem.ts](src/agent/systems/RumourSystem.ts)        # Propagation, credibility, corroboration, investigation (2124 lines)
│   │       ├── [CultSystem.ts](src/agent/systems/CultSystem.ts)          # Shrines, entity summoning, cult mechanics, targeted preaching (2145 lines)
│   │       ├── [ReligionSystem.ts](src/agent/systems/ReligionSystem.ts)      # Faith, prophets, revelations, deity chat (1834 lines)
│   │       ├── [JusticeSystem.ts](src/agent/systems/JusticeSystem.ts)       # Resolution courts, trials, voting, belief-consistent verdicts (975 lines)
│   │       ├── [PoliticalSystem.ts](src/agent/systems/PoliticalSystem.ts)     # Gentry/Commons camps, town policy voting, Alderman, bribery (899 lines)
│   │       ├── [DecisionEngine.ts](src/agent/systems/DecisionEngine.ts)      # LLM decision queue & the action dispatcher (887 lines)
│   │       ├── [ScheduleSystem.ts](src/agent/systems/ScheduleSystem.ts)      # Daily plans, activity blocks, idle/weather/exhaustion/health-recovery handling (917 lines)
│   │       ├── [SocialSystem.ts](src/agent/systems/SocialSystem.ts)        # Encounters, conversation batching & context (430 lines)
│   │       ├── [OutsiderSystem.ts](src/agent/systems/OutsiderSystem.ts)      # Investigator/Examiner spawning & combat (270 lines)
│   │       ├── [StorySystem.ts](src/agent/systems/StorySystem.ts)         # Narrates major story moments & events, incl. survivor/extinction beats (287 lines)
│   │       ├── [EnvironmentSystem.ts](src/agent/systems/EnvironmentSystem.ts)   # Localized tile corruption from cult shrines, entities & rituals; map-wide entity saturation
│   │       ├── [RelicSystem.ts](src/agent/systems/RelicSystem.ts)         # Forbidden relic creation, discovery & deity relic placement
│   │       ├── [SchemeValidator.ts](src/agent/systems/SchemeValidator.ts)    # Validates LLM-proposed Cult Scheme output against job affordances
│   │       └── [SystemDeps.ts](src/agent/systems/SystemDeps.ts)          # Shared dependency-injection interface between systems (280 lines)
│   ├── modes/
│   │   ├── [GameMode.ts](src/modes/GameMode.ts)                 # The three modes (Simulator, Cosmic Entity, Investigator - disabled), chosen mode kept in storage and in every village save
│   │   ├── [StartMenu.ts](src/modes/StartMenu.ts)                # Start menu: Continue / new village per mode, confirm before replacing the browser village
│   │   ├── [EntityHud.ts](src/modes/EntityHud.ts)                # Entity-mode HUD (invocations, faithful, resolve, ritual, manifestation) and the first-run intro card
│   │   ├── [UpgradeTree.ts](src/modes/UpgradeTree.ts)             # Cosmic Entity upgrade tree data: nodes, costs, passives, which cult events earn Influence (Entity mode only)
│   │   └── [UpgradeTreeView.ts](src/modes/UpgradeTreeView.ts)         # The tree window; clicks buy a node via the 'entity-unlock' event
│   ├── ai/
│   │   ├── [AIProvider.ts](src/ai/AIProvider.ts)              # OpenAI HTTP client & prompt system (1151 lines)
│   │   └── [PromptBuilder.ts](src/ai/PromptBuilder.ts)           # Prompt construction from agent state (505 lines)
│   ├── simulation/
│   │   └── [SimulationManager.ts](src/simulation/SimulationManager.ts)       # Central game loop, tick updates, weather, day/night (1021 lines)
│   ├── rendering/
│   │   ├── [Renderer.ts](src/rendering/Renderer.ts)                # Thin Phaser.Game bootstrap; forwards each tick's snapshot into TownScene (53 lines)
│   │   ├── [TownScene.ts](src/rendering/TownScene.ts)               # The Phaser Scene: tiles/buildings/agents/weather, real tileset art baked per building, pooled Text/Graphics (736 lines)
│   │   ├── [Camera.ts](src/rendering/Camera.ts)                  # Position/zoom state, map-fit min-zoom, GUI-inset pan-bounds clamping (129 lines)
│   │   ├── [WeatherEffects.ts](src/rendering/WeatherEffects.ts)          # Cloud drift & lightning (drawn into TownScene's Graphics); rain is a Phaser particle emitter owned by TownScene (273 lines)
│   │   ├── [HUDPanel.ts](src/rendering/HUDPanel.ts)                # DOM world-state readout (day/time, weather, population, corruption, relics) (126 lines)
│   │   ├── [DebugOverlay.ts](src/rendering/DebugOverlay.ts)            # Sidebar debug, whispers & JSON/CSV log export (1983 lines)
│   │   ├── [ConversationPanel.ts](src/rendering/ConversationPanel.ts)       # Rendering active conversation UI (97 lines)
│   │   ├── [PolicyPanel.ts](src/rendering/PolicyPanel.ts)             # Rendering town assemblies & policy voting (146 lines)
│   │   ├── [StoryNarrationPanel.ts](src/rendering/StoryNarrationPanel.ts)     # Rendering major town story moments (118 lines)
│   │   ├── [StoryLogPanel.ts](src/rendering/StoryLogPanel.ts)           # Village Chronicle log viewer (103 lines)
│   │   ├── [CourtPanel.ts](src/rendering/CourtPanel.ts)              # Rendering resolution trials (201 lines)
│   │   ├── [DeityChatPanel.ts](src/rendering/DeityChatPanel.ts)          # Rendering whispers & deity commands (199 lines)
│   │   ├── [RelicInfoPanel.ts](src/rendering/RelicInfoPanel.ts)          # Forbidden relic inspect panel (99 lines)
│   │   └── [LLMErrorPanel.ts](src/rendering/LLMErrorPanel.ts)           # Consecutive LLM-failure warning banner (156 lines)
│   ├── interaction/
│   │   ├── [EventBus.ts](src/interaction/EventBus.ts)                # Wildcard-supported pub/sub dispatcher (94 lines)
│   │   ├── [AgentInteraction.ts](src/interaction/AgentInteraction.ts)        # Direct agent interactions: attack, steal, help (435 lines)
│   │   ├── [ConversationManager.ts](src/interaction/ConversationManager.ts)     # Conversation state machine (184 lines)
│   │   └── [WorldInteraction.ts](src/interaction/WorldInteraction.ts)        # Structural world actions: harvest, work, shrines (322 lines)
│   ├── utils/
│   │   ├── [AStarPathfinder.ts](src/utils/AStarPathfinder.ts)         # Pathfinding implementation (117 lines)
│   │   ├── [ForbiddenKnowledgeRules.ts](src/utils/ForbiddenKnowledgeRules.ts) # Rules for forbidden/existential claims (163 lines)
│   │   ├── [JobIcons.ts](src/utils/JobIcons.ts)                # Vocation icons map (25 lines)
│   │   ├── [RumourRules.ts](src/utils/RumourRules.ts)             # Static rules for rumor updates (21 lines)
│   │   └── [PolicyRules.ts](src/utils/PolicyRules.ts)             # Definitions of political policy options (100 lines)
│   ├── rendering3d/                   # Three.js renderer: Renderer3D, Terrain, Buildings, Agents, Atmosphere, Wetness, Vehicles, PathTextures, EventVisuals, Labels, util (heightfield)
│   ├── audio/AudioManager.ts          # WebAudio: UI sounds, adaptive jazz score, ambience; singleton `audio`
│   ├── mobile/                        # MobileLayout.ts + mobile.css: bottom-sheet panels on touch screens
│   ├── agent/WorldConditions.ts       # Village-wide modifiers written by world events, read by Agent.updateNeeds
│   ├── agent/systems/NarrativeSystem.ts, MythosEvents.ts, MadnessSystem.ts   # World events / faction plots; the Mythos events; the d10 madness table
│   ├── rendering/RendererNotice.ts, avatar.ts               # "why 2D" notice; procedural portraits
│   ├── persistence/BackendClient.ts   # Browser side of the save service: every call resolves null on failure, never throws
│   ├── rendering/SavesPanel.ts        # Options → Save / Load dialogs and the village-ending banner
│   ├── diag.ts                        # ?diag=1 WebGL diagnostics page
│   ├── theme.css                      # The 1920s UI theme
│   └── [main.ts](src/main.ts)                        # Main launcher and config setup
server/                            # FastAPI + SQLite save service (app/main.py routes, app/db.py, tests/, run.sh, README.md)
```

### Dependency Graph
```
main.ts
  └── SimulationManager (game loop, time, input, day/night, weather)
        ├── World (tile grid, buildings, procedural generation)
        ├── Camera (position/zoom state, map-fit min-zoom, GUI-inset pan-bounds clamping)
        ├── Renderer (createRenderer: Three.js GameRenderer, or Phaser fallback with a notice)
        │     ├── Renderer3D (Terrain, Buildings, Agents, Atmosphere, Wetness, Vehicles, EventVisuals, Labels)
        │     └── TownScene (Phaser 2D fallback)
        ├── AudioManager (fed a sample of village state each frame; drives music and stingers)
        ├── HUDPanel (DOM world-state readout)
        ├── DebugOverlay (DOM-based debug panel)
        ├── EventBus (central event pub/sub)
        └── AgentManager (thin orchestrator: constructs Systems, wires SystemDeps, runs update loop)
              ├── Agent[] (individual agent state, movement, memory, faith, sanity)
              ├── AIProvider (LLM HTTP client, prophetic/cult prompt extensions)
              ├── PromptBuilder (prompt construction, context injection)
              ├── AgentInteraction (agent-to-agent interactions)
              ├── WorldInteraction (agent-to-world interactions)
              ├── ConversationManager (conversation lifecycle)
              ├── AStarPathfinder (pathfinding)
              └── Systems (agent/systems/*.ts — talk to each other only through SystemDeps)
                    ├── RumourSystem (Rumour spread, credibility, corroboration, investigation)
                    ├── CultSystem (Summoning rites, shrines, entity targeting, mob tracking)
                    ├── ReligionSystem (Faith levels, Prophet revelations, deity chat commands)
                    ├── JusticeSystem (Resolution Court trials, voter defense speeches, verdicts)
                    ├── PoliticalSystem (Gentry vs. Commons camps, policy town assemblies)
                    ├── DecisionEngine (LLM decision queue, executeLLMDecision dispatcher)
                    ├── ScheduleSystem (Daily plans, activity blocks, weather/idle handling)
                    ├── SocialSystem (Encounters, conversation batching)
                    ├── OutsiderSystem (Investigator/Examiner spawning & combat)
                    ├── StorySystem (Chronicles major town events, alerts, and narrations)
                    ├── NarrativeSystem (World events + faction plots; writes WorldConditions)
                    ├── MadnessSystem (d10 madness for villagers who see the Entity)
                    ├── EnvironmentSystem (Localized tile corruption from cult/entity/ritual activity)
                    └── RelicSystem (Forbidden relic creation, discovery & deity relic placement)
```

Each system is constructed once by `AgentManager` and receives a `SystemDeps` object (built
from `AgentManager`'s own fields/bound methods) rather than a back-reference to `AgentManager`
itself or to sibling systems — this is what keeps the split from just becoming a dozen files
that all still secretly depend on each other's internals. `DecisionEngine`, as the one dispatcher
that legitimately needs to reach every subsystem, is the sole exception and holds direct typed
references to the other eleven systems.

---

## Implementation Status

### Fully Implemented Features

| # | Feature | File(s) | Details |
|---|---------|---------|---------|
| 1 | **Project scaffold** | `main.ts`, `SimulationManager.ts`, `Renderer.ts` | Vite + TS, Phaser-backed rendering, `requestAnimationFrame` simulation loop at 16ms tick driving a separate Phaser scene update loop |
| 2 | **World generation** | `World.ts` | 60x40 grid, 32px tiles, water clusters, crossroads + roads, 8 buildings, trees |
| 3 | **Camera system** | `Camera.ts` | WASD/Arrow pan, +/- zoom, 1-9 agent follow, smooth interpolation, min-zoom clamped to the map-fit point, pan clamped to the map's edges (inset further on all four sides to clear the fixed GUI panels there) |
| 4 | **Agent class** | `Agent.ts`, `types/index.ts` | Names, personality traits, needs, health, inventory, vocations, memory buffer |
| 5 | **Pathfinding** | `AStarPathfinder.ts` | A*, 4-directional, Manhattan heuristic, smooth movement |
| 6 | **Agent rendering** | `TownScene.ts` | Hash-colored circles, names, health bars, emotion dots, job/rumour icons, ground shadows, a small per-agent idle bob, dead bodies with "RIP" |
| 7 | **LLM client** | `AIProvider.ts` | OpenAI-compatible, markdown fence stripping, action normalization |
| 8 | **Decision loop** | `DecisionEngine.ts`, `ScheduleSystem.ts` | Event-driven schedules/decisions; serialized LLM lane with blocking retry |
| 9 | **Memory system** | `Agent.ts`, `ScheduleSystem.ts` | Recent buffer + deterministic day-boundary compaction |
| 10 | **Prompt design** | `PromptBuilder.ts`, `AIProvider.ts` | Full system prompt: personality, action formatting, JSON-only output |
| 11 | **Event bus** | `EventBus.ts` | Pub/sub with wildcard `*`, timestamped event queries |
| 12 | **Agent-to-agent** | `AgentInteraction.ts`, `ConversationManager.ts` | Attack (20-50 dmg), steal, help (15-25 heal), flee, conversation |
| 13 | **Agent-to-world** | `WorldInteraction.ts` | Enter/leave buildings, work effects, destroy buildings, gather, build shrines |
| 14 | **Death system** | `AgentInteraction.ts`, `Agent.ts` | Permanent death, body rendered as world object, witnesses notify others |
| 15 | **Consequence propagation** | `AgentInteraction.ts` | Witness radius 8, memory updates, relationships, gossip propagation |
| 16 | **Debug overlay** | `DebugOverlay.ts` | F1 toggle, 400px panel, event log, agent inspect, CSV/JSON log export |
| 17 | **Simulation controls** | `SimulationManager.ts` | Pause (Space), speed multiplier, day/night cycles |
| 18 | **Log export** | `DebugOverlay.ts` | Export logs as JSON or CSV |
| 19 | **Weather system** | `SimulationManager.ts`, `ScheduleSystem.ts` | Transitions (clear/cloudy/rain/storm); weather-affected behavior |
| 20 | **Rumour propagation** | `RumourSystem.ts` | Rumour seeding, spreading in conversation, thought creation, credibility tracking |
| 21 | **Divine Whispers & Chat** | `DeityChatPanel.ts`, `ReligionSystem.ts` | Allow the user to act as a deity, whisper commands to agents, and chat directly |
| 22 | **Prophets & Revelations** | `ReligionSystem.ts` | Prophet role transitions, daily prophetic tasks (sacrifices, warn, convert) |
| 23 | **Cults & Summoning** | `CultSystem.ts` | Founding cults, naming congregations, gathering sum-charge to summon unkillable Entities |
| 24 | **Sanity & Corruption** | `ReligionSystem.ts`, `CultSystem.ts` | Permanent insanity behavior from existential shock, Priest corruption into hidden cultist |
| 25 | **Resolution Courts** | `JusticeSystem.ts`, `CourtPanel.ts` | Trial assemblies, LLM voter defenses, voting to Absolve, Exile, or Execute |
| 26 | **Political Camps** | `PoliticalSystem.ts`, `PolicyPanel.ts` | Division of town into Gentry/Commons; town assemblies to vote on economic/exile policies |
| 27 | **Office of the Alderman** | `PoliticalSystem.ts` | Reaching unanimous cult town conversion triggers election, granting decree power |
| 28 | **Outsider Escalation** | `OutsiderSystem.ts` | Spawn Investigators (investigating cause of death) and Examiners (investigating cult activity) |
| 29 | **Story Narration HUD** | `StorySystem.ts`, `StoryNarrationPanel.ts` | Visual log detailing major town narrative milestones |
| 30 | **Vocation Systems & Idle Watchdog** | `Agent.ts`, `ScheduleSystem.ts` | stuck/idle watchdog triggering `idle_recovery` behavior |
| 31 | **Environmental Decay & Weather Corruption** | `EnvironmentSystem.ts`, `TownScene.ts` | Cult shrines/entities/rituals spread localized, reversible tile corruption: brackish water, blighted crops, persistent fog |
| 32 | **Eldritch Blight** | `EnvironmentSystem.ts`, `types/index.ts` | Sustained high corruption permanently converts a GRASS/WATER tile's actual `TileType` into `BLIGHTED`/`BRACKISH_WATER` -- a lasting scar that outlives the corrupting source, unlike the reversible tint above |
| 33 | **Dreamscape (planted & spontaneous nightmares)** | `ReligionSystem.ts`, `ScheduleSystem.ts`, `PromptBuilder.ts` | Deity ability plants a bias/nightmare into a sleeping, cult-unaligned villager's mind; the same villagers can also spontaneously nightmare on their own, odds scaled by town corruption and low sanity. Surfaces in reasoning and conversation, fades on next sleep |
| 34 | **Create Forbidden Relic deity ability** | `RelicSystem.ts`, `SimulationManager.ts`, `TownScene.ts`, `DebugOverlay.ts` | Deity ability to write and place a custom forbidden relic directly on the map. Unbelievers of the relic's associated deity gain the knowledge but face an 80% chance of immediate permanent insanity, unless shielded by cult conviction. |
| 35 | **Targeted Preaching** | `CultSystem.ts`, `DecisionEngine.ts`, `ScheduleSystem.ts` | A preaching cult member seeks out and travels to the nearest convertible villager instead of only sermonizing from the shrine |
| 36 | **Belief-Consistent Court Sentencing** | `JusticeSystem.ts` | Non-cultist voters cannot vote to punish an accusation they don't believe, and execution requires firm, high-confidence belief in a genuinely grave claim, otherwise the vote is downgraded to exile |
| 37 | **Low-Health Recovery** | `ScheduleSystem.ts` | Below 50 HP, an agent is compelled toward the apothecary once sleep/hunger needs are met, latching into recovery mode until fully healed; the exhaustion-sleep safety net no longer excludes insane agents |
| 38 | **Extended Cult Conviction Immunity** | `RelicSystem.ts`, `RumourSystem.ts` | Sanity-shielding from forbidden-knowledge revelations (rumours and relics alike) now covers every cultist — secret prophets, leaders, and rank-and-file members — not just leadership |
| 39 | **Alderman Political Fixes & Outsider/Relic Narration** | `PoliticalSystem.ts`, `OutsiderSystem.ts`, `AgentManager.ts`, `RelicSystem.ts`, `EnvironmentSystem.ts`, `StorySystem.ts` | Gentry voters lean against any village-funded policy spend by default; a deity-placed relic now fires its own `deity_relic_created` moment distinct from an organically-written one; Investigator/Examiner arrivals and deaths, and an Alderman's naming, are chronicled; a successful Entity summon now instantly saturates the whole map's corruption to maximum |
| 40 | **Survivor Composition & Cult Extinction Story Beats** | `StorySystem.ts`, `AgentManager.ts` | Ticked every update: narrates once when every living villager belongs to a cult, once if a cult leader ends up the sole living survivor, and once when every cult that ever existed in the game has died out |
| 41 | **Cult Schemes** | `CultSystem.ts`, `SchemeValidator.ts`, `RelicSystem.ts`, `Agent.ts`, `PromptBuilder.ts`, `AIProvider.ts`, `SystemDeps.ts` | An LLM proposes a job-flavored covert scheme (which mechanical primitive, `relic_exposure` or `conversion_influence`, and a `subtle`/`moderate`/`bold` risk posture) for each of all 9 jobs' cult leaders once per simulated day; a validator rejects anything the leader's vocation doesn't afford (`JOB_AFFORDANCES`); the engine alone computes actual potency from the leader's ambition/faith/cult size/reputation, capped by the chosen risk; the leader then physically travels to their job building and holds a visible multi-minute "preparing" activity before the scheme actually executes, during which a nearby Priest/Constable/Examiner has a small chance to notice and seed an ordinary rumour naming them; execution reuses the existing relic-creation and conversion-progress mutators, so discovery/counterplay is free via the existing Forbidden Relic and investigation pipelines |
| 42 | **Unkillable Entity & Investigator/Examiner as Investigators** | `Agent.ts`, `AgentInteraction.ts`, `ReligionSystem.ts`, `OutsiderSystem.ts`, `RumourSystem.ts` | Per Lovecraftian lore, a bound Entity can no longer be destroyed by combat under any circumstances — the prior Investigator/Examiner exception to `takeDamage`'s demon shield is removed, so instant-kills, divine smiting, and even Investigator/Examiner attacks always deal zero damage. Investigators and Examiners are reframed as investigators rather than monster hunters: an Investigator now has standing investigative authority (via `getInvestigationAuthority`) over unresolved death-related rumours and, once one exists, drives the same interview/finding pipeline ordinary villagers use instead of aimlessly patrolling buildings; an Examiner already had equivalent authority over cult-related rumours. Both will still engage an Entity on sight and fight indefinitely, but the fight can never end in its death. |
| 43 | **Phaser Rendering Migration & Camera Fixes** | `Renderer.ts`, `TownScene.ts` (new), `Camera.ts`, `WeatherEffects.ts`, `HUDPanel.ts` (new), `SimulationManager.ts` | Replaced the hand-rolled Canvas 2D immediate-mode redraw with a Phaser 3 `Scene`: the static tile+tree layer is baked once into a texture (with per-tile grass shading) and only rebaked if a tile permanently changes type (e.g. Eldritch Blight), agent/building name & icon labels are pooled `Text` objects updated in place rather than recreated every frame, rain is a real Phaser particle emitter (density-scaled for storm vs. rain), and buildings/agents get soft drop shadows plus a small per-agent idle bob. `Camera.ts`'s plain position/zoom math is unchanged and still drives the view (via `cam.centerOn`/`cam.setZoom`), so all mouse/keyboard input handling in `SimulationManager` was untouched by the migration. The world-state HUD moved off-canvas into a DOM panel (`HUDPanel.ts`), consistent with the other DOM overlays. Camera also gained two bounds it lacked under the old renderer: `minZoom` is clamped to the zoom level at which the whole map first fits the viewport (`setMinZoomToFitMap`, recomputed on resize) so zooming out further can't reveal empty void past the map's edges, and panning (drag, WASD/arrows, agent-follow) is clamped to the map's bounds (`clampToMapBounds`) with extra inset on all four sides (`setHorizontalPanInset`, `setVerticalPanInset`) so the map's edge always lands clear of the fixed HUD/Rumour-tracker column, the Agent States panel, the top Deity-abilities/Simulation-Controls/Entity-summon bar, and the bottom conversation panel, rather than underneath any of them. |
| 44 | **Real Tileset Art (Kenney "Tiny Town", CC0)** | `TownScene.ts`, `public/tiles/tiny-town.png` | Swapped the flat-color procedural tiles/buildings for a real 16x16 pixel-art spritesheet: grass (with a few hashed tile variants for texture), dirt paths, cobblestone roads, and standalone trees are tiled/stamped into the static bake via `RenderTexture.repeat`/`drawFrame`; each building is composed at bake time from a tiled roof band over a tiled wall with a centered door, using one of two palettes (`warm`: blue-gray roof/tan wall, or `stone`: red roof/gray wall) picked per `BuildingType`, with `TOWN_SQUARE` instead tiling the stone plaza texture and `PARK` tiling plain grass -- no walls on either. Water/corruption/relics remain flat-colored (the pack has no water art) since those still need to tint dynamically at runtime. A throwaway, never-added-to-scene `Image` (`stampImage`) is reused to hand `RenderTexture.draw` a scaled sprite frame, since `repeat`/`drawFrame` only ever draw at native 16px size. |

### Partially Implemented / Simplified

| Feature | Current State | Gap |
|---------|--------------|-----|
| **Building interiors** | `Building.interiorTiles` exists but never populated | Buildings render as surface rects with roofs; no interior navigation |
| **Memory summarization** | Deterministic compaction at day boundaries | Summaries are extractive rather than LLM-generated |
| **Rule-based fallback** | Warning logged when LLM unavailable | No explicit rule-based behavior system |

### Not Yet Implemented

| Feature | Notes |
|---------|-------|
| **Tests** | No testing framework or test files |
| **Spatial partitioning** | No quadtree/grid index; brute-force `getNearbyAgents` |
| **Runtime log filtering** | Debug overlay filters display only, not simulation behavior |

---

## Configuration

### Default Settings (`main.ts`)
```
Map:        60 x 40 tiles, 32px per tile
Agents:     10
LLM:        the page's origin (or ?llm=URL), model from the server's /v1/models (or ?model=NAME)
Memory:     25-event buffer, compacted at each day boundary
Tick rate:  16ms (~60 FPS)
```

### Keyboard Controls
| Key | Action |
|-----|--------|
| WASD / Arrows | Pan camera |
| + / - | Zoom in / out |
| 1-9 | Follow agent by index |
| Space | Pause / resume |
| M | Mute / unmute sound |
| F1 | Toggle debug overlay |
| Click / tap | Select agent |

---

## Key Design Decisions

### Agent Freedom
- **Unrestricted** — LLM can choose any action including violence, theft, destruction. This is a simulation.

### Agent Decision Cycle (event-driven)
```
Day start → LLM daily schedule → execute task block
Task completion / interaction / notable event → LLM → next task block
```

### LLM Output Structure
```json
{
  "action": "move|talk|work|rest|attack|steal|destroy|help|flee|build|gather|eat|sleep|idle|investigate|interrogate|...",
  "target": "agent_name|building|object|null",
  "reasoning": "why the agent chose this",
  "dialogue": "what they say (if applicable)",
  "emotionalState": "happy|neutral|sad|angry|afraid|excited|tired|hungry|panicked|grieving|..."
}
```

### Action Types (31 values)
`move`, `talk`, `work`, `rest`, `attack`, `steal`, `destroy`, `help`, `flee`, `build`, `gather`, `eat`, `sleep`, `idle`, `investigate`, `interrogate`, `call_examiner`, `cry`, `pray`, `conjure`, `summon`, `resurrect`, `heal`, `bless`, `curse`, `ritual`, `preach`, `invite_cult`, `build_shrine`, `bribe`, `corrupt`

`corrupt` is not an LLM-chosen action — it is emitted by `EnvironmentSystem` when a tile crosses the visible corruption threshold (see below), not by any agent decision.

### Emotional States (12 values)
`happy`, `neutral`, `sad`, `angry`, `afraid`, `excited`, `tired`, `hungry`, `panicked`, `grieving`, `ambivalent`, `determined`

### Relationship Types (6 values)
`neutral`, `friend`, `enemy`, `ally`, `romantic`, `fear`

### Tile Types (8 values)
`grass`, `road`, `water`, `building`, `tree`, `path`, `blighted`, `brackish_water`

`blighted` and `brackish_water` are never placed by world generation -- they only ever appear as a runtime, permanent conversion of a `grass`/`water` tile by `EnvironmentSystem`'s Eldritch Blight mechanic.

### Building Types (16 values)
`home`, `shop`, `town_square`, `park`, `restaurant`, `church`, `workshop`, `pier`, `carpenter_workshop`, `market`, `guardhouse`, `apothecary`, `manor`, `tavern`, `farm`, `cult_shrine`

### Agent State
```
position, personality (6 traits), needs (hunger/energy/social), health,
inventory, relationships[], fears, grudges, alliances,
reputation, alive, memory (recent buffer + summarized long-term),
job, emotion, path, conversation state, faith, sanity, permanentInsanity
```

### Personality Traits (6)
`aggression`, `friendliness`, `curiosity`, `caution`, `ambition`, `creativity`

### Memory System
- **Recent buffer** — Last 25 events directly in context
- **Summarized long-term** — Older descriptions are compacted locally at each day boundary
- Balances cost/accuracy with rich agent awareness

### World Data
- Tile grid: 60x40, each tile has type + walkability + optional building reference + optional `corruption` intensity (0..1, absent on untouched tiles)
- Procedurally generated each run: water clusters, crossroads, roads, 8 buildings, scattered trees
- Buildings placed near roads with collision checking
- Corruption is layered on top at runtime by `EnvironmentSystem`, not part of generation

### Event Propagation
```
Action → Event emitted → World state updated →
Nearby agents observe (radius 8) → Their memory updated →
The event queues an LLM reaction for affected agents
```

### Death System
- Agents can be killed and stay dead (removed from active pool)
- Body remains as a world object others can see and react to (rendered with "RIP" label)
- Gossip spreads news of death to nearby agents, degrades killer reputation

### Relationship System
- Bidirectional strength tracking between agent pairs
- Auto-classifies: FRIEND (strength > 70), ENEMY (strength < 30)
- Attack → hostile, Help/Conversation → friendly, Steal → hostile

### Conversation System
- Conversations are exclusive pairs: an agent already speaking with someone cannot be placed into a second conversation, and turns/events are recorded only after the pair operation succeeds
- Proximity encounters fire once per entry. A pair must separate beyond the encounter radius before it can trigger another greeting; genuine later re-encounters rotate contextual openers
- Conversation inactivity closure is suspended while either participant has a queued or pending decision, preventing the serialized LLM lane from timing out a partner response
- Proximity check + 45s cooldown between conversations
- Known agents always exchange a brief greeting on encounter; unfamiliar agents may greet or ignore based on a configurable multiplier (35% base chance)
- Auto-close on max turns, 5 simulated minutes of inactivity, or partner moving too far
- Context passed to LLM for ongoing dialogue continuity

### Rumour & Belief Subsystem (`RumourSystem.ts`)
- Successful theft, injury, death, and building destruction can form natural rumours.
- Agents pass rumours only when their dialogue actually mentions the claim; friendliness and the listener's authority affect whether a relevant rumour comes up naturally.
- Each unique speaker affects credibility once according to their reputation; conduct and verified or unsubstantiated claims update reputation over time.
- Semantically related rumour pairs corroborate each other once, adding 10 percentage points to both credibility scores up to a 95% cap; relation counts are visible in both rumour panels.
- During conversation, creativity-weighted rolls can invent a new local suspicion when there is nothing to share or mutate a known unverified claim. Mutation attempts occur once per agent/claim, invention has a three-simulated-hour agent cooldown, and both must appear in spoken dialogue before transmission.
- Rumours carry provenance independently from factual status (`event`, `anonymous`, `intuition`, `dream`, `divine`, or `mutation`). The whisper source-hint box infers provenance; divine hints can name a deity.
- `rumourExtremeBeliefProbability` controls the chance that first exposure locks an agent into full belief or denial; other agents remain uncertain until evidence arrives.
- Direct whisper recipients are seed believers: they receive a locked believer stance regardless of the configured probability or later contradictory evidence, except that atheists reject whispers as false with a fixed denier stance.
- Every rumour delivery and investigation result creates a private `thought` memory recording that agent's interpretation.
- A newly informed agent must mention the rumour to their first subsequent conversation partner other than the source who introduced it; the pending marker clears only after the claim is actually spoken.
- `rumourPropagationMultiplier` scales both the chance that an encounter with shareable information becomes a conversation and the organic non-pending rumour mention chance; forced first shares are unaffected.
- **Romance & prejudice** (`RomanceSystem.ts`, `utils/Society.ts`; wired in `AgentManager`, hooked in `RumourSystem.deliverRumour` via `deps.judgeRomanceRumour`): every villager has `ancestry` (yankee, irish, french_canadian, italian, black, jewish, native, weighted; drives skin tone via `skinFor` in `rendering3d/Agents.ts`), a private `orientation` (straight/same_sex/both; shown only in the debug overlay), and `attitudes` {propriety, prejudice}, all rolled in the `Agent` constructor and defaulted for old saves in `Agent.restore`. `RomanceSystem.advance` runs hourly (weddings/partings/widowhood daily). *Sparks*: mutually attracted pairs with regard ≥ 55 may begin a `lover` bond (rare; married villagers stray less the stricter they are); it is secret with odds 0.95 adultery / 0.7 same-sex / 0.45 across ancestry / 0.08 otherwise. An open couple is seen the same day and becomes gossip; a secret one is found by a (curiosity-weighted) neighbour at 1.2%/hour, once (`lover.exposed`). Open, free, opposite-sex couples marry after 3+ days (10%/day, 6% across ancestry): `marriedTo`, a public `wedding` event the news desk logs for the evening column. Gossip carries `Rumour.romance` flags {adultery, sameSex, crossAncestry}; tame, discreet wording only. `RomanceSystem.judge` runs as a hearer receives it: `Society.condemnation` (propriety, plus faith, for adultery and same-sex; prejudice scaled by how exposed the pair's minority is, for cross-ancestry) above 0.45 raises belief, lowers each party's reputation (1.5 × level) and the hearer's regard; fondness softens it (×0.65) or, for a scandalous pair, makes them doubt; a husband or wife named in an affair is made `ANGRY`, believes it (≥ 0.8), and their bonds with both fall to enemy. Outside romance, `factionBeliefShift` adds a prejudice shift for damaging claims about someone of another ancestry (up to ~+0.2, larger the fewer such villagers there are; `exposureOf`) and distrust of such sources; `factionSpin` has strict/live-and-let-live and outsider-suspicion tellings. Prompts get a private `lifeLine` (spouse, attachment, strong propriety/prejudice; the model is told to show prejudice in trust and assumption, never in insults). No slurs or stereotype text are generated anywhere. Mutated rumours keep the `romance` flags. **Reach into courts, belief and cults** (helpers at the bottom of `utils/Society.ts`): (1) *Court votes*: `JusticeSystem.leanFor` → `courtLean` gives each juror a lean in ±0.3 (prejudice vs a differently-descended accused, scaled by `exposureOf`; disapproval of a known scandal the juror believes; a friend's loyalty −0.08; the accused's reputation ±0.06). `effectiveStance` bends the juror's beliefs by it (an unsure juror convicts at conf + lean ≥ 0.55, a shaky believer doubts at < 0.55; fixed/seeded beliefs are not bent) in both the fallback vote and `enforceBeliefConsistentCourtVote`, and the execute threshold uses conf + lean; the LLM prompt also gets the juror's private leanings (told not to voice them as insults). Cult-bloc votes are unchanged. (2) *Rumour belief*: a villager the hearer already condemns over scandal talk is easier to believe ill of (`applyFactionBias`, + level × 0.1), on top of the prejudice shift in `factionBeliefShift`. (3) *Cult conversion*: `CultSystem.conversionLeanFor` → `conversionLean` (±0.2) is added to the conversion `chance` and, ×40, to preaching influence: the shunned (low reputation), the scandal-hit and those with a secret attachment are more open; strict moralists, those who distrust the preacher's background, and those who disapprove of a scandal-hit preacher are less.
- **Loyalty bias** (`utils/RumourBias.ts`, hooked into `RumourSystem`): when a rumour is delivered, `applyFactionBias` shifts the recipient's confidence by up to ±0.3 (`factionBeliefShift`): rival-camp subject +0.12, own-camp subject −0.14, source of own/rival camp +0.06/−0.08, fellow cultist accused −0.25, rival cult +0.1, cult talk −0.18 for a hidden cultist, +0.18 for an anti-cult group member, +0.1 for a Church of Christ member. Applies only to damaging or cult-related claims where relevant, skips extreme/seeded/directly experienced beliefs and the rumour's own subject, and leaves a `biasNote` on the belief that is also put in the recipient's decision prompt. When someone repeats a rumour, `maybeMutateRumour` asks `factionSpin` whether their loyalties give them a motive: if so the chance of mutating rises (+0.18, cap 0.5), the direction is chosen by motive rather than a coin flip (escalate against a rival camp or for cult alarm; soften for their own camp or to deflect for their cult), a flavoured sentence is appended, and the child rumour records `spin` (who, why, direction) and the motive in its provenance. Bribed `associate` cult roles and the Church of Christ do not count as hidden cults.
- The independent left-side Rumour & Belief Tracker summarizes live claim state and renders the newest private `thought` events; it continues updating when the F1 debug overlay is hidden.
- Rumours are explicitly unverified in prompts; relevant jobs launch investigation blocks that resolve claims as verified or unsubstantiated from recorded evidence.
- The Sheriff treats every unresolved rumour as an investigation priority. Sheriff rumour triggers move ahead of routine queued decisions, remain separate when several arrive together, and can proceed even when another profession is already investigating.
- The debug overlay can whisper a rumour to one agent or the entire town.
- Reach, transmissions, credibility, investigation status/findings, and the three most recent reactions are visible in the Rumours & Whispers panel.

### Religion & Whispers Subsystem (`ReligionSystem.ts`)
- Agents track faith plus named deity confidence/revelation counts.
- Divine messages can be adopted based on prior faith, preserved in dialogue and thoughts, spread to others, and strengthened or weakened by later findings; fixed/seeded stances remain evidence-resistant.
- The first agent to accept a direct divine whisper changes their vocation to a **Prophet**. They receive daily LLM-generated prophetic revelations, command executable tasks (e.g., sacrifice, warn, convert), and found cults.
- Faith & Atheism: Agents track faith levels and deity confidence. The town begins with at least one atheist (capped faith) who resists preaching/recruitment, while others can convert, grow in faith, or lose faith.

### Cults & Shrines Subsystem (`CultSystem.ts`)
- Cult leaders recruit members (`form_cult`), who gain specialized tasks (`pray`, `heal`, `bless`, `curse`, `resurrect`).
- Leaders deterministically build physical shrines near them, directing cult sermons and rites to that preferred location.
- **Entity Summoning** — Cult leaders lead collective summoning rites, gathering fellow members to generate an Entity summon charge. Per Lovecraftian lore, a summoned Entity can never be destroyed by combat — not by instant-kills, divine smiting, court execution, or an Investigator/Examiner's attacks — and instead pursues user-defined attack or travel commands.
- **Permanent Insanity** — Witnessing Entity manifestations or targeted divine actions can drive non-cultist/nonbelieving agents permanently insane, forcing panicked and erratic behaviors that persist through saves and reloads.
- **Corruption Twists** — Direct whispers to a Priest can corrupt them, making them a hidden Prophet/cult leader. They rename their congregation to evoke ancient, inhuman deities while retaining their public Priest facade to avoid suspicion.
- **Defection & Mobs** — Disillusioned members defect, becoming enemies of their former cult and potentially forming anti-cult groups. High-aggression cults can form mobs to hunt down and attack nonbelievers.

### Justice & Trials Subsystem (`JusticeSystem.ts`)
- **Resolution Courts** — When a rumour reaches everyone in town (or an authority override triggers), the village gathers at the town square for a trial.
- The accused delivers an LLM defense, and villagers vote to **Absolve**, **Exile** (inactive/hidden state), or **Execute** (permanent death).
- **Belief-Consistent Sentencing** — `enforceBeliefConsistentCourtVote` runs after every non-cultist voter's LLM/fallback vote (cult members follow their bloc's directed vote instead, per `applyCultCourtInfluence`, and are unaffected by this check). A voter who does not actually hold a believer stance on any of the claims is forced to `absolve` regardless of what the LLM chose. A voter who chose `execute` is downgraded to `exile` unless they believe a genuinely court-eligible ("grave") claim with at least 85% confidence — an execute vote otherwise reads as inconsistent with how firmly that voter actually believes the accusation.

### Political Camps Subsystem (`PoliticalSystem.ts`)
- **Political Camps (Gentry vs. Commons)** — Agents are split into wealth-ranked political camps.
- A Selectman or high-reputation villager periodically calls town assemblies to vote on economic policies (boosting specific jobs with wealth) or banishing Investigators/Examiners.
- **Office of the Alderman** — If a cult leader converts the entire village, they can run for Alderman (requiring a unanimous vote). Seating them grants absolute decree power, overriding court majority votes and assembly policies. A successful, unanimous election now also fires an `alderman_named` Story Narration moment.
- Gentry voters no longer lean toward supporting a wealth policy just because it favors Merchant/Selectman trades — every wealth policy spends the village's funds, and the Gentry campLean is now a flat -0.4 against it regardless of beneficiary, with direct self-interest (the voter's own job matching the target job) as the remaining route to Gentry support.

### Story Narration Subsystem (`StorySystem.ts`)
- Chronicles major town events and milestones (cult formation, prophet appointments, entity summons, trials, Alderman elections, outsider arrivals/deaths, deity relic manifestations, etc.).
- Feeds these moments to a custom UI panel (`StoryNarrationPanel`) for visual display and narrative tracking.
- `checkSurvivorComposition` and `checkCultExtinction` run every tick off `AgentManager`'s living-agent list rather than off any single death/exile event, since an agent can stop being alive through many separate paths (combat, starvation, suicide, execution, exile, sacrifice). Each narrates once per game: every living villager belonging to a cult (`only_cultists_survive`), a cult leader left as the sole living survivor (`cult_leader_sole_survivor`), and every cult that ever existed in the game having gone extinct (`cults_extinguished`, gated on a cult having actually existed at some point so a fresh village doesn't narrate its own absence).

### Scheduling Subsystem (`ScheduleSystem.ts`)
- Generates and validates each agent's daily plan, starts/completes timed activity blocks, and runs the fallback/idle-recovery, exhaustion-sleep, night-sleep, low-health-recovery, and storm-shelter-seeking checks every tick.
- Owns `activeBlocks`/`dailySchedules` and every other system reaches it only through the shared `SystemDeps.startBlock`/`getAbsoluteMinute` callbacks — nothing else on the timeline manipulates blocks directly.
- **Low-Health Recovery** (`enforceLowHealthRecovery`) — A sane, living, non-demon agent whose health drops below 50 is added to `recoveringHealthAgentIds` and stays there (even after ticking back above 50) until health reaches `maxHealth`, avoiding a stall right at the threshold. Once sleep (energy >= 90) and hunger (<= 40) needs are settled, and the agent isn't mid-sleep/flee/attack, it is redirected to `work` at the nearest apothecary for 30 minutes. Permanently insane agents are excluded, matching `enforceNightSleep`'s exclusion of the insane from routine, non-erratic behavior.
- `enforceExhaustionSleep` — the last-resort collapse safety net for an agent at zero energy — no longer excludes permanently insane agents. They're still excluded from the *normal* nightly schedule so their behavior reads as erratic, but excluding them from this net too made insanity a guaranteed, irreversible death sentence via unrecoverable exhaustion.

### Decision Engine (`DecisionEngine.ts`)
- Owns the per-agent LLM decision queue and `executeLLMDecision`, the dispatcher that turns a parsed LLM response into a concrete action (move/talk/attack/pray/preach/bribe/etc.) and routes it into whichever subsystem owns that action.
- The one place in the codebase that legitimately needs direct references to all eleven other systems, since a single decision can touch rumours, cult, religion, justice, or politics in the same turn.
- **Targeted Preaching** — a `preach` decision for a cult member now first calls `CultSystem.findNearestConvertTarget` to find the closest living, convertible, non-immune villager. If one exists and is farther than `PREACH_LISTEN_RADIUS - 3`, the agent moves toward them instead of the shrine; once in range, preaching proceeds targeting that villager. With no convert target, preaching falls back to the previous shrine-travel behavior. `ScheduleSystem`'s in-progress `preach` block tracks `stillTraveling` against the live convert target's distance (falling back to shrine-distance) so the travel phase resolves correctly either way.

### Social Subsystem (`SocialSystem.ts`)
- Detects agent-to-agent encounters, batches/pre-generates conversation turns, and builds the contextual dialogue (including rumour mentions) fed to the LLM for a conversation turn.

### Outsider Subsystem (`OutsiderSystem.ts`)
- Spawns and drives Investigators (arrive after repeated deaths) and Examiners (arrive when a Priest confirms multiple cultists). Both are fundamentally investigators, not monster hunters, and will confront but can never destroy an Entity (see `takeDamage`'s unconditional demon shield in `Agent.ts`).
- `updateInvestigatorPatrolAndCombat` gives the hardcoded (non-LLM) Investigator three priorities each tick: (1) if an Entity is within 8 tiles, close in and attack it indefinitely — the fight can never end in the Entity's death; (2) otherwise, if any unresolved rumour matches `getInvestigationAuthority`'s death-related keywords for the `Investigator` job (`RumourSystem.ts`), drive it through the same `prepareInvestigationDecision`/`advanceRumourInvestigations`/`completeRumourInvestigation` interview pipeline ordinary villagers use for their own rumours, reaching a verified/unsubstantiated finding; (3) with no open lead, fall back to patrolling town buildings for new anomalies. An Examiner needs no equivalent hardcoded loop — being LLM-driven, it already receives investigative authority over cult-related rumours the same way a Priest does.
- Each arrival fires its own `investigator_called`/`examiner_called` Story Narration moment. `AgentManager.handleOutsiderKilled` listens on the same `attack`-death event `handleCultLeaderKilled` already watches and fires `investigator_killed`/`examiner_killed` when the victim is a living outsider, rather than threading a story-moment call through every kill path (combat, sacrifice) that could end an outsider's life.

### Environment Subsystem (`EnvironmentSystem.ts`)
- Ticks once per simulated minute, collecting active corruption sources — cult shrines (scaled by living membership; a corrupted Priest's congregation anchors on its rededicated church instead, since that cult never builds a separate `CULT_SHRINE`), living Entities (strongest, moves with them), and in-progress summoning rituals — and spreads a decaying 0..1 corruption value into a sparse map of nearby tiles with distance falloff.
- Mirrors the current value directly onto `World.tiles[y][x].corruption` (rendered by `TownScene.ts` as a tint plus, past a heavier threshold, a persistent localized fog), so it persists for free through the existing tile save/load path; a small amount of bookkeeping state (which tiles have already been narrated) is snapshotted separately by `AgentManager`.
- Fires a one-time `land_corrupted` event and Story Narration moment the first time a water tile turns brackish or a farm's crop fails; other corrupted tiles remain visually affected without their own discrete event.
- Corruption only grows near an active source and decays back to zero once nothing sustains it, so the transient tint is a reversible, visible consequence of cult/entity activity rather than permanent world damage.
- **Eldritch Blight**: a GRASS/WATER tile that stays at or above `BLIGHT_THRESHOLD` for `BLIGHT_SUSTAIN_MINUTES` straight simulated minutes permanently converts its actual `TileType` to `BLIGHTED`/`BRACKISH_WATER` -- this survives the transient corruption value later decaying to zero, and the first such conversion ever fires its own `eldritch_blight` Story Narration moment distinct from `land_corrupted`.
- `advanceCorruption()` gates on `Math.floor(getAbsoluteMinute())`, not the raw value -- `SimulationManager.updateDayNight` advances simulated time as a continuously-changing float every frame, so comparing the unfloored value would make the "once per simulated minute" throttle (and therefore every rate constant tuned against it) fire on nearly every frame instead.
- **Map-Wide Entity Saturation** (`saturateWholeMap`) — the moment a bound Entity manifests (`ReligionSystem.summonDemon`, via `SystemDeps.saturateMapCorruption`), every tile on the map is slammed to full (1.0) corruption instantly, rather than letting corruption crawl outward from the summoning site at the usual `GROWTH_RATE`. Tiles outside the Entity's own `DEMON_RADIUS` still decay back down over time via the normal `advanceCorruption` loop once nothing else touches them — this only guarantees the map-wide shock of the manifestation itself.

### Relic Subsystem (`RelicSystem.ts`)
- When `RumourSystem.completeRumourInvestigation` finishes (any investigation, verified or not), there is a flat 16% chance (`RELIC_CREATION_CHANCE`) the investigator pens their findings into a `ForbiddenRelic` (`World.relics`, keyed by id, rendered on the map as a diamond marker and persisted for free through the existing world save/load path) instead of the finding simply living on the rumour. A relic created this way fires a `forbidden_relic_created` Story Narration moment.
- A separate roll (base 35% chance, raised by 30% if the author already carries `forbiddenKnowledge` entries, and by 15% if the rumour text is cult/ritual-flavored, up to an 85% cap) decides whether the relic's text actually contains forbidden knowledge. If it does, the author immediately risks their own sanity via `applyExistentialWitnessReaction(..., 'forbidden_relic')` -- the same denial/reinterpretation/obsession/nihilism/revelation/madness branching used elsewhere for reality-breaking reveals, up to and including permanent insanity.
- If the author belonged to a cult when they wrote it, the relic is tagged with that cult's id/name and deity (`chooseDeityName`); a relic with no cult tag has no conversion effect, only the forbidden-knowledge risk.
- `advanceRelics()` ticks once per simulated minute: any living agent who is not the author, not already a member of the relic's cult (or is a member of a group actively opposed to it), and wanders within `DISCOVERY_RADIUS` (2.5 tiles) of it triggers a one-time discovery -- applying the same existential-witness roll if the relic is forbidden, and, for a cult-tagged relic, a personality-weighted chance of `maybeTriggerWillingCultJoin` toward that deity. Each agent only ever triggers a given relic's discovery once (`ForbiddenRelic.discoveredByAgentIds`).
- A relic never decays or is consumed by discovery -- it stays on the map (and in the HUD's relic count) as a standing, re-discoverable hazard for every agent who passes near it afterward, unlike a rumour or a planted dream.
- **Deity Forbidden Relic Placement**: The player can invoke a Deity ability to construct and place a custom forbidden relic directly on a map grid tile, firing a `deity_relic_created` Story Narration moment distinct from an organically-written relic's. The relic is tagged with an associated deity and has a fixed severity of 90. If an agent wanders within the discovery radius:
  - If the agent already believes in the relic's associated deity (confidence >= 50%), they are unaffected and ignore the relic.
  - If they do not already believe in that deity, they gain the written text as forbidden knowledge (appended to `forbiddenKnowledge`), and face an immediate 80% chance of permanent insanity (triggering the `'madness'` reaction via `resolveExistentialReaction`) — **unless they are a cultist** (`agent.state.secretProphet || agent.state.cult != null`), whose conviction shields them from this roll entirely, the same exemption applied to forbidden-knowledge rumours. Otherwise, they resolve the knowledge via normal existential-witness reactions.

### Cult Scheme Subsystem (`CultSystem.ts`, `SchemeValidator.ts`)
- Every living cult leader/founder is offered one covert **scheme** per simulated day (`CultSystem.maybeProposeCultScheme`, gated like `ReligionSystem.ensureDailyPropheticClaim` but keyed per-leader rather than a single Prophet scalar): a job-flavored tactic that uses their public vocation as cover to advance the cult, built from `JOB_AFFORDANCES[job]` (per-job `buildingTypes`, `allowedPrimitives`, `baseJobPower`, `maxRelicSeverity`, `allowsForbiddenKnowledge` in `Agent.ts`) so every job's schemes are plausible for that vocation without any bespoke per-job code path.
- **LLM chooses strategy, engine decides efficacy.** `PromptBuilder.buildCultSchemePrompt`/`AIProvider.generateCultScheme` ask the LLM for exactly two mechanically-relevant choices — a `primitive` (`relic_exposure` or `conversion_influence`) and a `risk` posture (`subtle`/`moderate`/`bold`) — plus purely cosmetic narrative (cover story, method, steps). The LLM never outputs a numeric strength. `CultSystem.computeSchemeIntensity` derives the actual potency deterministically from the leader's own `personality.ambition`, `beliefSystem.faith`, `reputation`, and living cult size, then clamps it to a ceiling set by the chosen risk (subtle ≤30, moderate ≤65, bold ≤100) — a low-standing leader choosing "bold" gets no more power than their circumstances actually support.
- `SchemeValidator.validateSchemeProposal` rejects any LLM output whose primitive isn't in the job's `allowedPrimitives`, or whose risk isn't one of the three valid values, before it ever reaches execution; a rejection is logged as a dev-only `cult_scheme_validation_failed` event (leader, job, primitive, reason, attempt) and triggers one retry with the rejection reason folded into the follow-up prompt. Two failures fall back to a small hardcoded scheme per job (`CultSystem.FALLBACK_SCHEMES`) rather than blocking that leader's cycle. Every scheme records its `proposalSource` (`llm` / `llm_retry` / `fallback`) so it's possible to tell, while tuning, whether the local model is actually producing valid job-specific output.
- **Execution reuses existing mutators, adding no new mechanics.** A `relic_exposure` scheme calls `RelicSystem.createSchemeRelic`, planting a `ForbiddenRelic` near a building of the job's own type, with `severity`/`containsForbiddenKnowledge` derived from the computed intensity and the job's own ceiling (a low-intensity scheme from a job with `allowsForbiddenKnowledge` never crosses the forbidden-knowledge floor, so e.g. a middling carpenter's idol carries conversion risk without an immediate sanity threat). A `conversion_influence` scheme calls the existing `advanceCultConversionProgress` against listeners near the leader's own workplace. Once a scheme-planted relic is in `world.relics`, it goes through the exact same `RelicSystem.advanceRelics()`/`handleDiscovery()` proximity pipeline as any other relic — sanity risk, cult-join rolls, and eventual investigator discovery are all "free," no new counterplay code required.
- Every job affords `conversion_influence`; `relic_exposure` is available to Farmer, Carpenter, Merchant, Fisherman, Doctor, Selectman, Innkeeper, and Priest (severity ceiling and forbidden-knowledge eligibility tuned per job's real-world plausibility — a merchant's trinket never carries true lore, a priest's consecrated object can). Constable is `conversion_influence`-only (no natural covert object to plant) but carries an elevated `baseJobPower`, reflecting a guard's coercive social leverage.
- Resolution narrates through the existing `StorySystem.queueStoryMoment` pipeline under two new kinds, `cult_scheme_relic_planted` and `cult_scheme_influence_spread`, styled to foreground the banality of the leader's ordinary labor concealing what was actually planted or spread.
- **A scheme is a real, physically-enacted sequence, not an instant effect.** Once validated, `CultSystem.beginCultSchemePreparation` seeds a synthetic `activeBlocks` occupation for the leader directly (bypassing `ScheduleSystem.startBlock`, whose `'work'` case would otherwise fire ordinary work side-effects at the leader's current position before they've gone anywhere) and starts them moving toward their job building — `CultScheme.status` walks through `'proposed' → 'traveling' → 'preparing' → 'resolved'/'rejected'`, mirroring how `gatherCultForSummoning`/`advanceSummoningProcess` already manage a leader's block in place across many ticks. Occupying `activeBlocks` is what blocks `ScheduleSystem.startDueScheduleBlocks()` from interrupting the leader with a fresh decision mid-scheme; once arrived (`<=2` tiles of the building center), the leader holds a flat 30-minute `'preparing'` activity (`CultSystem.SCHEME_PREP_DURATION_MINUTES`) before `executeCultScheme` actually fires.
- **Interruption is free.** Any existing priority flow that already clears or replaces an agent's `activeBlocks` entry (an attack, exile, a court summons) is detected on the next `advanceCultSchemes` tick via the `ActiveBlockEntry.schemeId` tag no longer matching, and the scheme is abandoned (`status: 'rejected'`) — no changes needed to those other systems.
- **Witnessing seeds ordinary evidence rather than a scripted "caught" outcome.** While `'preparing'`, `CultSystem.maybeWitnessSchemePreparation` checks for a nearby Priest, Constable, or Examiner (not a fellow cultist) via the existing `Agent.getNearbyAgents` proximity helper; on a personality-weighted roll (witness curiosity raises it, leader caution lowers it), it seeds one ordinary, cult-flavored rumour naming the leader via the existing `createRumour`/`registerAgentCreatedRumour` — feeding the same investigation/court pipeline documented in SOCIAL.md rather than a new discovery mechanic. The scheme itself is not slowed, weakened, or aborted by being witnessed; only a new rumour now exists.

### Dreamscape Subsystem (`ReligionSystem.ts` / `ScheduleSystem.ts`)
- `ReligionSystem.plantDream` is an invocation-gated Deity ability that plants free-text bias into a currently-sleeping, cult-unaligned villager's mind (`AgentState.dream`); cult members are immune, mirroring the existing Church-of-Christ shielding pattern.
- Whether it lands as an ordinary dream or a nightmare is rolled against the target's current sanity -- lower sanity raises the odds of a nightmare, which also drains extra sanity and sets fear.
- `ScheduleSystem.rollSpontaneousNightmare` runs the instant any cult-unaligned villager starts a fresh sleep block, independent of the player: odds are driven by `AgentManager.getTownCorruptionLevel()` (a 0..1 blend of `EnvironmentSystem`'s ambient tile corruption and the cult-affiliated share of the living population) plus the same sanity weighting, capped at 15%.
- Either source writes the same `AgentState.dream` shape; `PromptBuilder.formatDreamPersona` surfaces it explicitly in conversation prompts so the villager is nudged to bring it up unprompted, and it also reaches decision/schedule prompts naturally via the private memory event pushed alongside it. It clears automatically the next time that villager falls asleep.

### Pathfinding & Movement (`utils/AStarPathfinder.ts`, `World.ensureDoorAccess`)
- 8-way A* with a binary heap, road cost 0.65, no corner cutting, then exact string-pulling using a supercover line test.
- Closed buildings can only be entered through the door: the middle tile of the south wall (`doorOf(b)`), reached from the doorstep tile just south. `World.ensureDoorAccess()` clears trees and water in front of every door after generation.
- `WorldInteraction.handleWork` sends a villager to their job building (it no longer treats the square as a workplace).
- `SocialSystem`: at most 6 simultaneous talkers, no new chats while the LLM is saturated, `suppressEncounters` for 45 game minutes after an assembly or court; `AgentManager` closes a conversation when the agent has a route and a non-`talk` block.

- **Sheltering and door loops** (`ScheduleSystem`): in a storm, `enforceWeatherSafety` sends outdoor villagers to the nearest indoor building with a `move` block flagged `stormShelter`, which holds until the storm has passed (it used to end on arrival, so the schedule sent them out again and the storm sent them back in). `breakDoorLoops` is a general guard: six door crossings within 30 game minutes marks a villager, and the next time they are inside their block is replaced by a 45-minute `idle`.

- **Load throttle** (`SimulationManager.updateLoadThrottle`): the clock factor follows the number of villagers waiting for the model, checked every 250 ms. Over the request pool it cuts the clock at once in proportion (at most by half per check, floor 0.1); at or under half the pool it wins the clock back by 0.04 per check; in between it holds. Changing the speed up is a ramp, not a step: the lived speed is kept (`livedSpeed / requestedSpeed`) and the loop earns the extra speed back as the model keeps up. `?autothrottle=0` turns it off.

- **Whispering a command to a cult leader**: a divine whisper to the village's Prophet *or to the leader/founder of any cult* queues a prophetic interpretation (`RumourSystem` acceptance path), so a leader who is not the Prophet is no longer ignored once the Prophet's seat is taken. A whisper telling a single cult leader or the Prophet to begin the summoning ritual is upgraded to a divine command even if no deity was named as its source. A summoning task that cannot be carried out now emits a `prophetic_task_failed` event (not a cult leader, no free site, fewer than three living members) instead of vanishing. A summoning needs three living cult members at the site; success grants an Entity summon charge, which the player then spends with Create Entity.

- **Gender** (`utils/Gender.ts`): `AgentState.gender` ('male' | 'female') is assigned by `Agent.createAgentPool` (a random 40–60% women, names drawn from separate shuffled lists) or by `OutsiderSystem`; `genderOf` / `pronounsOf` / `inferGender` read it, falling back to the first name for older saves. The 3D figure (`Agents.buildPerson`) and the SVG portrait (`avatar.ts`) share `adaptOutfit`, which gives women cloches and kerchiefs in place of men's caps; `PromptBuilder.identityLine` tells the model who the villager is and tags other villagers in lists.

- **Stall watchdog** (`AgentManager.llmWatchdog` / `breakLLMStall`): checked once a second. A stall is: at least 70% of the living villagers (min 3) waiting on the model (a pending decision, a `pending` / `retrying` / `sent` status, or a queued trigger with no active block) and no request or decision completing for 90 s (`?stallMs=`, min 20 s) — or the exclusive request slot held for over 150 s. Breaking it: bump `queryEpoch` (stuck callers ignore late results), bump `counterEpoch` (decisions started before the reset cannot undo its bookkeeping), clear the exclusive flag, the shared-request count, the pending decisions and the statuses, then give 60% of the waiting villagers a deterministic block by need (`deterministicAction`: eat if hungry, sleep at night or if worn out, rest if tired, otherwise work), drop their queued triggers, and restart the model's queue in stages (`recoveryMaxConcurrent` = 2 for 45 s). It emits an `llm_watchdog` event and a status line in the controls. The **Unstick** button (Options → Troubleshooting, beside Refresh Agents) runs the same break on demand (`debug-unstick`). Progress is counted by `DecisionEngineState.progress`, bumped whenever a decision or a request finishes.

- **Theme pass**: trades and buildings fit a 1920s New England hill village. Jobs: Fisherman (was Blacksmith), Constable (was Town Guard), Doctor (was Healer), Selectman (was Steward), plus Carpenter, Merchant, Innkeeper, Farmer, Priest. Buildings: `pier` (replaces `smithy`: a boathouse placed on the shore by `World.placeBuildings`, with `Building.waterSide` telling the model which way the jetty runs), `apothecary` is the doctor's clinic, `manor` is the town hall, `guardhouse` the constable's office, `tavern` the inn; names, descriptions and the LLM's speech prompts say 1920s New England, not medieval. A village generates `agentCount + 4` buildings so every workplace exists. Footprints are per type (`World.footprintFor`): homes 4x4 to 5x4, the pier 5-6x4, the clinic and constable's office about 5x5, the carpenter's shop 6-7x5, the town hall and inn 7-8x6, the market 8-9x6, the farm 8-9x7 and the meetinghouse 7-8x9 (taller too, with a tall steeple), instead of every building being a random 4-6 tiles square. Saves from before are migrated on load (old job names, `smithy` → `pier`, old clinic names).

### Madness Subsystem (`MadnessSystem.ts`)
- Once a minute, anyone in the open within 10 tiles of a living Entity breaks: sanity goes to 0 and the insanity is permanent, but how is a **d10** roll: 1 amnesia, 2 catatonia, 3 hysteria, 4 terror, 5 mania, 6 paranoia, 7 homicidal rage, 8 worship frenzy, 9 despair, 10 hallucination.
- The result is stored on `AgentState.madness` (kind, roll, label), logged, shown as a tag on the agent card and injected into the LLM prompt via the entry's `prompt`.

### Narrative Subsystem (`NarrativeSystem.ts`, `WorldConditions.ts`)
- The director runs once per game minute. From day 3, if no crisis is active and no court or assembly is running, an event starts every 3+ days in daylight hours; from day 2 a **faction plot** starts every 2+ days.
- Event kinds: `famine`, `drought`, `plague`, `harsh_winter`, `omen`, `bountiful_harvest`. Each template fixes the mechanics (duration, `active`/`ifPassed`/`ifRejected` condition modifiers, instant effects, camp stances, optional weather). Weights respond to the village (hunger raises famine odds, corruption raises omens, a harvest tends to follow a hard time).
- The event is put to the village as a `'narrative'` policy proposal (`PoliticalSystem.queueProposal`/`buildNarrativeVote`), and `finalize` resolves it via `NarrativeSystem.resolveVote`.
- `WorldConditions` is a shared singleton: `hungerRate`, `energyRate`, `foodRelief`, `regenMul`, `drainPerHour`, `sanityDrainPerHour`, `headline`. `Agent.updateNeeds` reads it; fed and rested villagers regenerate about 1 HP per game hour (times `regenMul`).
- Plots (`smear`, `sabotage`, `vote_rigging`) are chosen by the most ambitious member of a camp against the most respected member of the other; `getVoteBias(camp)` makes a rigged camp vote as a bloc.
- The LLM writes the text through `generateNarrativeText` (guided JSON, `NARRATIVE_SCHEMA`); templates stand in if it fails. Both emit story moments `world_event` / `faction_plot`.
- `getVisualState()` feeds the renderer (`EventVisuals`, atmosphere tint, villager looks).
- Game time: 1 game minute = 6,000 ms of simulation delta; 1 game hour = 360,000 ms.

- **Mythos events** (`systems/MythosEvents.ts`): `shared_dreams`, `the_stranger`, `the_gate`, `the_colour`, `wrong_mind` and `tide_pact` are extra `NarrativeKind`s with the same template, vote and conditions flow. `NarrativeSystem` calls `mythos.begin / resolve / hourly / end` and, daily, `releaseOverdue` and `payPact`. They only enter the pool from day 4 once `dreadFactor` (corruption, deaths, cults, days) is above 0.12, and weight rises with it. Per-event data lives in `NarrativeEvent.data` (`MythosData`: site, startedMinute, expelled, vigil, victimId, warpedAt).
  - **Fates**: the assembly's vote and the outcome are separate. `MythosEvents.FATES` gives, per event, the chance the assembly is never convened (`rollNoVote`; the Gate always) and the odds of each `Fate` (`helps` / `futile` / `backfire` / `twist` / `unanswered`) when it votes to act (`rollFate`). `resolve()` returns the fate; `NarrativeSystem.resolveVote` picks the world conditions from it (`ifPassed` only for `helps`, `worsened(ifRejected)` for `backfire`). The fate is hidden until `reveal()` runs some 3–8 game hours later from the hourly hook, which emits the true result and applies its side effects. `NarrativeEvent.fate/revealed/noVote/revealAtMinute` drive the HUD status and visual intensity. The Tide's Bargain is special: accepting signs the pact, refusing sets `data.imposeAtMinute` and the pact is imposed regardless 36 game hours later.
  - Reuses: the dream system (`AgentState.dream`), the rumour system (sourced from `'world'`), `EnvironmentSystem` via temporary corruption anomalies (`setCorruptionAnomaly` / `clearCorruptionAnomaly` on `SystemDeps`), relationships, cult membership (`devotion` joins), weather intervention and the political vote bias.
  - New state: `AgentState.displaced` (the Yith swap: originals kept so the mind can be returned), `AgentState.transformation` (Dagon, stage 1–3, permanent) and `AgentState.warpCount` (the 3D view jumps instead of gliding). `NarrativeState.pact` records a signed Tide's Bargain.
  - Prompts: `PromptBuilder.mythosLine` describes the borrowed mind or the stage of the change in conversation, schedule and decision prompts.
  - Visuals: palettes in `EventVisuals`, tints in `Terrain`, a pillar of light over the Colour or the Gate (`getVisualState().site`), and sea-green skin and coat on the changed (`Agents`).

### 3D Renderer (`rendering3d/`)
- `Renderer3D` implements the same `GameRenderer` interface as the Phaser scene. `createRenderer` (`rendering/Renderer.ts`) picks 3D or 2D, shows a notice with the reason for any fallback, and retries with plain settings.
- **Terrain** is a render-only heightfield (`util.ts`: `groundHeight`, `standHeight`, `MAX_HILL`): levelled pads under buildings, flat water banks, graded road corridors. Roads meander (`roadWarp`); bridges are road tiles with `bridge: true`. Scenery is instanced in 15-tile cells, frustum-culled, with LOD (`setDetail`) dropping detail and tree shadows at 40+ visible tiles.
- **Biomes** (`World.ts`): river, lake, river_lake, marsh (`?biome=`).
- **Agents**: walk to a building's front, the door swings, and they shrink through it; villagers already inside a building at load are shown as indoors. Umbrellas, hunching, lanterns/torches after dark (a shared pool of real lights goes to the lanterns nearest the camera).
- **Atmosphere**: sky, sun/moon, fog, weather, windows and lamps. Street lamps and the town-square posts share one lamp list with ground glow and a pool of real lights. Also the corruption collapse look at 100% and event tints.
- **Touch devices** default to no shadows (`?shadows=1` enables them), 2 lamp lights, 2 lantern lights and pixel ratio ≤ 1.25.

### Audio Subsystem (`audio/AudioManager.ts`)
- Singleton `audio`, started on the first user gesture. `SimulationManager.feedAudio` gives it an `AudioSample` each frame (hour, day, paused, weather, peak corruption, crisis, demon, alive count, madness count, story moments ready, policy session count); it samples at 4 Hz.
- **Dread** (0..1) measures how far the village has fallen (corruption, deaths, madness, the Entity, crises, days). It rises quickly and recedes very slowly. Night and weather only add a small, temporary mood.
- **Score**: a swing band scheduled ahead on the audio clock (one beat = a pair of swung eighths) playing rhythm changes in Bb: walking upright bass, piano comping, bebop-style muted-trumpet phrases built on chord tones, a brass section, brushes, and a faint crackle. As dread rises: tempo falls from about 180 bpm to about 30, swing straightens, timing and tuning loosen, notes go wrong, the drums and horns drop out, and the drone, pad, dissonance and heartbeat fade in (the drone is silent until dread passes about 0.1).
- **Church fallen**: `AudioSample.churchConverted` is true while any living villager's cult has an id starting `cult_christian_` but is no longer named "The Church of Christ" (ReligionSystem renames it when the priest is corrupted). The rise sets dread to at least 0.62 immediately (and as a floor), plays the `church_fall` stinger, silences the band for about 3 s, then fades in an organ (periodic-wave stack following the chords), a three-voice vowel choir and a tolling bell pair (`conv` 0..1), while the band's volume, drums and tempo are cut by `conv`. A save loaded into an already fallen village starts at `conv` 1 with no stinger.
- **Ambience**: wind, rain/storm noise, night crickets, daytime birds.
- **Effects** (`audio.play(name)`): click, open, close, toggle, error, select, pause, resume, speed, confirm, gavel, toll, gong, madness, demon, chronicle, dawn. A delegated pointer listener plays UI sounds for buttons automatically (override with `data-sfx`).
- **Bridges and fences** (`Terrain`): a bridge deck spreads `BRIDGE_WIDEN` past the tile on each side, so it is wider than the road it carries, with stone parapets and a dark underside along the new edges. Along the tarmac road, runs of about five tiles get a roadside fence (weathered post-and-rail, or a paler picket) on open lawn only: never beside a door, footpath, water or building, and following the road's bend. Fences are scenery, not part of the simulation.
- **Indoor villagers**: when someone is inside a closed building, `Labels` shows their portraits (`renderAvatar`, the same bust as the agent list) in a tray above the building's sign, up to four plus a `+N` chip, with the speakers first and the selected villager outlined gold. A conversation's speech bubble comes from the speaker's own portrait.
- **World sounds** (`audio.footstep/door/hoof/honk/engineNote`): positional, rendered from the 3D layer. `earGain()` (`rendering3d/util.ts`) fades each by distance from the camera focus, so only what is on screen is heard. Footsteps ring on road and cobble and are muffled on earth; doors latch and creak open and thud shut; a motor vehicle idles as a chugging engine (the nearest one only), a horse cart clops, and a driver held up by a villager honks.
- Settings (mute, music and effects volume) are stored in `localStorage` (`ai-town-audio`). `M` toggles mute. They are changed in the Options screen (`rendering/OptionsPanel.ts`, opened by the Options button in the simulation controls or by dispatching `open-options`); elements marked `data-self-sound` make their own sounds, and `data-sfx="name"` picks a UI sound for a button.

- **View switch**: the Options screen offers 3D / 2D. `switchRenderer(kind)` (`rendering/Renderer.ts`) stores the choice in `localStorage` (`ai-town-renderer`), clears the `r3dFailed` flag and reloads with `?renderer=` set; the village is saved on `pagehide` and restored on load. `?renderer=` overrides the stored choice; `getActiveRenderer()` reports which renderer is drawing.

### The Village Gazette (`NewsDesk.ts`, `StorySystem.queueArticle`, `GazettePanel.ts`)
- Articles are `StoryMoment`s with a `format` ('news' | 'tabloid' | 'obituary' | 'notices' | 'digest'; absent/'chronicle' means the Lovecraftian chronicle), a `deck`, `byline`, `pullQuote` and `edition` (the game day). The chronicle panels and popups show only chronicle entries; `GazettePanel` shows the rest.
- `NewsDesk` is fed from the event bus (`AgentManager.setupEventListeners`) and each tick: `death` → obituary (once per villager, never demons or outsiders; deferred a minute so the matching `attack` event is on record: it says who killed them, and a `cult_mob` event says if it was a mob; the cause never shows a raw agent id, and a cult sacrifice is reported only as "found dead"). A killing also gets a news report (`news_killing`) and a chronicle story (`murder`, or `mob_killing` if it was the mob's work); a mob forming gets a chronicle story (`cult_mob`); `court_resolution` → news; `policy_resolution` → council report (the event carries a `ballot` from `PoliticalSystem.ballotReport`: the question, the count, and up to three named quotes each for and against, so the article quotes both sides); `world_event` ending in `_ended` → news built from `NarrativeSystem.publicFacts` (only public facts, including a measure later found to have failed); `OutsiderSystem` → arrival report (`announceArrival`); a rumour heard by at least 70% of the village (min 4) → tabloid (at most one a day, once per rumour); from day 2 at 06:00 → the notices column.
- **Evening digest** (`NewsDesk.eveningDigest`, called each tick next to `dailyNotices`): from 22:00, once per day (`lastDigestDay`), queues a `digest` article (kind `news_digest`, no photograph). `NewsDesk.note()` logs what the village hears as it happens (deaths with the publicly told cause, court verdicts, assembly results, ended crises, outsiders arriving, mobs forming; `dayItems`, kept two days); at digest time the day's items (up to 6) are joined with up to five rumours that first appeared today or reached 2+ more villagers since the last digest (`seenRumours`, `reachAtDigest`), a retold rumour appearing in both tellings. The house style forces hearsay language and forbids stating anything unproven as fact; nothing secret (rumour `spin` motives, hidden cult ties) is passed in. A day with nothing to report prints no column. All of it is saved in `NewsDesk.exportState`.
- `StorySystem.queueArticle` queues the piece on its own chain (parallel to the chronicle's narration chain) without holding the exclusive LLM slot; backlog guard: above 6 pending, tabloid and notices are dropped; above 12, everything. `writeArticle` calls `AIProvider.writeArticle(format, prompt)` (guided JSON, a house style per format, told to use only the supplied facts); if the model is unavailable or fails, `plainArticle` builds a template version. Non-notice pieces then go through the same `illustrate` picture pipeline.

### Chronicle Illustrations (`StorySystem.illustrate`, `Renderer3D.captureShot`, `rendering/ChronicleImages.ts`)
- Runs after a story moment's narration is ready (inside the same narration chain, so LLM requests stay ordered). Only when `deps.getIllustrator()` is non-null, i.e. the 3D renderer is in use (`SimulationManager` hands `renderer.captureShot` to `AgentManager.setIllustrator`).
- **Direction**: `AIProvider.directIllustration(prompt)` (guided JSON, `SHOT_SCHEMA`) returns a `ShotDirection`: subject, up to three `alsoInFrame` villagers, framing (close-up / medium / wide), angle (low / eye / high), side (front / left / right / back), time (dawn / day / dusk / night), weather and a caption. The prompt gives the story and lists the real buildings and villagers (`ShotCandidates`, built by `AgentManager.buildShotCandidates`), and the model may only name those.
- **Resolution**: `StorySystem.resolveShot` maps names to an `IllustrationShot` (a villager indoors becomes their building); if the model fails or names something unknown it falls back to the villager the story is about, a building suited to the story kind, or the town square.
- **Capture**: `Renderer3D.captureShot` queues the shot; at the start of the next frame `renderShot` resizes the canvas to 880×560, overrides the camera, the hour and the weather (atmosphere, lamps, lanterns, full level of detail, thinner fog), renders, reads the JPEG, then restores the player's camera, size and lighting before the normal frame runs.
- **Resilience**: `Renderer3D.captureShot` takes the shot at the next frame, or after 1.5 s straight away if no frame has run (a background tab runs none), and `StorySystem.illustrate` tries the renderer up to three times (4 s apart) before marking the picture `failed` with a `reason`. A story with no picture (failed, or told while the 2D view was up) shows "No picture was taken for this story (reason)" in the chronicle log with a **Take picture** button, which dispatches `debug-retry-illustration` → `StorySystem.retryIllustration`.
- **Developing**: `developPlate` auto-exposes dark shots, applies sepia, contrast, grain and vignette per pixel. Images are kept in memory by moment id (`chronicleImages`) beside the entry; `StoryMoment.illustration` holds the status (`pending` / `ready` / `failed`) and caption, and `chronicle-illustration` window events tell `StoryNarrationPanel` and `StoryLogPanel` to refresh.

### Mobile Layout (`mobile/`)
- On narrow or touch screens (`(max-width: 820px)`, `(max-width: 1100px) and (pointer: coarse)`, or a short coarse-pointer landscape) `<html>` gets a `mobile` class: panels become bottom sheets chosen from a nav bar, the map keeps the screen, and pinching zooms the map.

### Test / Debug URL Parameters
`?capture=1` (exposes `__sim`, `__r3d`, `__cam`, `__world`, `__nav`, `__audio`), `?hour=N`, `?biome=`, `?renderer=2d|3d`, `?lowpower=1`, `?shadows=0|1`, `?diag=1`, `?autopilot=0`, `?llm=URL`, `?forcefail=1` (test only, with capture).

### Logging
- Every action logged: timestamp, agent, action type, target, outcome, world-state delta
- Causation chain: each log entry links to triggering events
- Filterable/searchable in debug overlay
- Exportable to JSON/CSV

## LLM Configuration
- **Provider**: OpenAI-Compatible endpoint
- **Current endpoint**: Configurable in `main.ts`
- **Current model**: Configurable in `main.ts`
- **Action aliases**: Normalized
- **Response parsing**: Markdown code fence stripping, JSON parsing with fallback

## Development Commands
```bash
npm run dev      # Start Vite dev server
npm run build    # TypeScript compile + Vite production build
npm run preview  # Serve production build
```

### Road traffic (`rendering3d/Vehicles.ts`)
Render-only. Scaled to 1.4–1.55× the model units so a car is clearly bigger than a villager (lane offset 0.4). Spawns at the map-edge ends of road tiles (max 4, 2 on low-power), cart/tourer/lorry/coupé, moves tile to tile along `TileType.ROAD` (bends via `roadWarp`, right-hand lane offset, straight 72% at junctions), yields to living agents within ~1.5 tiles ahead and to vehicles ahead (gives up after 14 s), slows in rain, no spawns in storms or after dark. Own geometry per vehicle, disposed on despawn. Not in the simulation state or saves.

### Assembly votes are not pure bloc votes
Camps lean, they don't bind. Crisis votes: camp stance gives p=0.72/0.28 (not 0.75/0.25), a quarter of voters decide for themselves (p=0.5), and each voter is swayed by the tally so far (±0.35 × (support share − 0.5)). Wealth votes: gentry lean −0.28 (was −0.4). The LLM prompt says camp loyalty is not binding. A tied hall (not Alderman grants) is decided by the convener's casting vote (a coin flip if the convener didn't vote) and the report says so. With two evenly split camps taking opposite stances a measure now passes about half the time (it was about a third).

### Roads are tarmac
`TileType.ROAD` tiles are drawn (and widened: each road tile spreads 0.32 tile onto the verge on sides with no road beside it, so a car fits in a lane) with `asphaltTextures()` (`PathTextures.ts`): dark grey asphalt with aggregate chips and patched areas, smooth and low-bump, with a faded dashed white centre line on straight stretches (not at junctions; built in `Terrain` from `roadAt` neighbours, following the road's bends). `TileType.PATH` stays packed earth, so roads and paths read differently. The cobble generator is kept in `PathTextures.ts` but no longer used.

### Music dread
`AudioSample.corruption` is the worst single tile's corruption. `dread` rises at 5% of the gap per 250 ms tick (a few seconds to take hold) and recedes slowly, so the score turns quickly when something real happens (a priest corrupted, a death). An earlier attempt to make it arrive slowly (spread of corruption, 0.6% per tick, gating on cultists, a softened dissonant tone) was reverted: the "waaa" heard at the start of a fresh village was not the dissonance at all but the church choir, whose breathing LFO was wired into its level and so sounded at all times. That is fixed (the LFO acts on its own stage upstream of the level). The `?mute=` switches (`jazz,pad,drone,dissonance,organ,choir,notes,beat,bell`) and `__muteAudio()` remain for isolating a sound.

### Tarmac roads and cobbled footpaths
There is a single tarmac road through the village (horizontal 65% / vertical 35%, edge to edge, `TileType.ROAD`; buildings are placed along it, favouring the middle, 500 attempts each). The cobbled footpaths (`Tile.cobble`, also `TileType.ROAD` so buildings, pathing and doors treat them alike) are laid by `World.layFootpaths()` after the buildings are placed: every closed building gets a path from its door to the nearest road, and ~60% of homes, shops, workshops and apothecaries get a shortcut across the grass to a hub at least 9 tiles away (church, inn, market, manor, pier, square, guardhouse). Routes are a randomised Dijkstra over a smooth noise field (patches of easy and awkward ground), keeping off roads and house walls, so they wander like worn paths. `Terrain` draws tarmac widened with a centre line and cobbles one tile wide with a narrow verge; vehicles only drive on tarmac. Old saves have no `cobble` flag, so their roads stay all tarmac.

## Save service (server/) and the end state

- `server/` is a FastAPI + SQLite service (see `server/README.md`). `src/persistence/BackendClient.ts` is the browser side. **Nothing autosaves**: Options → Save (`SavesPanel`, default name is a timestamp) writes a `manual` save; Options → Load lists all saves, stores the choice in `sessionStorage` (`LOAD_KEY`) and reloads, and `main.ts` boots from it once. Otherwise the page boots from browser storage as it always did.
- `AgentManager.createSnapshot` also holds the story (`StorySystem.exportState`: chronicle, village paper, narrate-once flags), the narrative director (`NarrativeSystem.exportState`), the news desk, and the cult-scheme gate. Entries still `pending` at save time are written again after a load (`StorySystem.resumeUnfinished`); chronicle pictures are stored on the service per run.
- End state: `AgentManager.getEnding()` reads `village_remains` / `cult_leader_sole_survivor` / `village_empty`. `SimulationManager.checkEnding` pauses and shows a banner asking for a save; it saves nothing itself. `cults_extinguished` is a milestone, not an end.
- **Example deployment** (an Alpine LXC container): nginx serves `/var/www/ai-town`, proxies `/v1/` to a local vLLM server and `/api/` (256 MB body limit) to `127.0.0.1:8765`. The service is the OpenRC unit `village-server` (user `village`; code `/opt/village-server`, venv `.venv` inside it; DB `/var/lib/village/village.db`; log `/var/log/village-server.log`). Update the front end by replacing `/var/www/ai-town`; update the service by unpacking `server/app` into `/opt/village-server` and `rc-service village-server restart`. Back up the `.db` file to back up all saves. Before a change, keep the previous `dist` tarball and `/etc/nginx/http.d/default.conf`.
- Save tests: `server/.venv/bin/python -m pytest server` (API round trips, gzip bodies, retention, chronicle, end state, list-all). Front-end flow was verified with headless Chromium against `vite` plus the service (save, then load replaces a later state; no saves appear without asking).
