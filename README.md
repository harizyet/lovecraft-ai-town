# Lovecraft AI Town Simulation
Framework forked from [AI Town](https://github.com/M1rceaDogaru/ai-town)

![AITown](ai-town.png)

> ## LLM Usage & Decisions
> Agent decisions are event-driven. Each agent requests a daily schedule once at the start of a simulated day, then requests a new decision only when a task block completes, another person comes into close proximity or interacts with them, or they witness a notable world event. LLM requests are serialized; a failed request retries immediately and blocks later requests so queued events remain ordered. Rendering and movement ticks do not call the LLM. Usage still depends on agent count, event frequency, and retries, so monitor costs when using a paid service.

A simulated 1920s New England village, rendered in 3D (with a 2D Phaser fallback), where LLM-powered AI agents live, interact, make decisions, and cause real-world consequences. Agents have unrestricted freedom — they can help, harm, steal, kill, build, or destroy. All actions are logged with full causation chains.

Inspired by the research paper [Generative Agents: Interactive Simulacra of Human Behavior](https://arxiv.org/pdf/2304.03442).

---

## 🌟 Features

### 🏰 World & Vocation System
* **Procedural World Generation** — A 60x40 tile grid map with roads, rivers, lakes or marsh, forests, rocks and 8+ buildings featuring a two-tile clearance footprint and road-side collision alignment.
* **Women and men** — A new village is a mix of women and men (between two in five and three in five are women), with first names to match. Gender shows in the 3D figures (skirts, bobs and buns, cloches and kerchiefs in place of caps and bowlers), the portraits, and in how the LLM is told who each villager is and refers to them; the outsiders who arrive (Investigator, Examiner) may be either. Older saves infer gender from the first name.
* **Period Jobs & Workplaces** — Agents hold the trades of a 1920s New England hill village, each with a workplace of its own: **Fisherman** at the boathouse and wooden pier (always built on the shore, with a jetty running out over the water), **Carpenter** at the carpenter's shop, **Merchant** at the Grange market, **Constable** at the constable's office and lockup, **Doctor** at the village clinic, **Selectman** at the town hall, **Innkeeper** at the inn, **Farmer** at the farm, and **Priest** at the meetinghouse. Homes are clapboard saltboxes and Cape Cod cottages.
* **Inactivity Watchdog** — Tracks and resolves agent inactivity; if an agent is stuck or idle for 15 simulated minutes, it triggers an `idle_recovery` pathfinding action to find nearby agents for conversation or fall back to useful work.

### 🗣️ Rumours, Whispers & Belief Dynamics
* **Loyalty-Coloured Belief** — A villager's political camp (Gentry or Commons), hidden cult, church or anti-cult group leans on how they take a rumour: a rival camp's scandal is easy to credit, a friend's or a fellow cultist's is not, cultists wave off talk of cults while anti-cult groups expect the worst, and a story from the other camp is distrusted. The same loyalties give them a motive to bend a story as they pass it on (escalating against rivals, softening for their own, deflecting for the cult, sounding the alarm against it); the result is recorded on the rumour as a spun variant.
* **Love, Scandal & the Town's Prejudices** — Villagers have a background (old Yankee stock, Irish, French-Canadian, Italian, Black, Jewish or Native; their skin tone follows it), a private orientation, and personal attitudes toward propriety and toward people unlike themselves. Villagers who are fond of each other may begin walking out together, or keep it secret (nearly always when one is married, mostly when two women or two men, often across the lines the town keeps). Open couples may marry (two of one sex cannot, in this town and time); attachments also end, and widowhood is handled. A secret is found out by a curious neighbour and becomes gossip, kept to what a village would say aloud. Each hearer judges it by their own morals: the strict condemn and think the worst and lower the couple's standing, the easy-going shrug, friends think the best, and a husband or wife named in an affair turns jealous and hostile. The same prejudice makes villagers readier to believe ill of someone of another background, more so the fewer such villagers there are, and teller's morals bend the story as it travels. Prejudice is shown as consequence (belief, blame, reputation), never as slurs. It also reaches the **court**, where each juror's prejudices, morals, friendships and the accused's standing tilt how readily they credit the accusations and how severely they vote (not for cult-bloc votes), and **cult recruitment**, where the shunned and those with a life to hide are more open to joining and strict moralists or those who distrust the preacher's background are less.
* **Organic Rumour Propagation** — Significant events (theft, injuries, deaths, property damage) seed natural rumours. Agents share unverified claims during dialogue.
* **Corroboration & Credibility** — Multi-source tracking adjusts credibility based on speaker reputation. Semantically related claims naming the same agent, building, or event corroborate each other, reinforcing personal belief stances.
* **Extreme Belief Bias** — Controlled by `rumourExtremeBeliefProbability`, exposing agents to immediate full belief or denial of claims. Direct whispers seed locked believer stances, except for atheists who reject whispers.
* **Prophets & Divine Revelations** — The first agent to accept a direct divine whisper changes their vocation to a **Prophet**. They receive daily LLM-generated prophetic revelations, command executable tasks (e.g., sacrifice, warn, convert), and found cults.
* **Faith & Atheism** — Agents track faith levels and deity confidence. The town begins with at least one atheist (capped faith) who resists preaching/recruitment, while others can convert, grow in faith, or lose faith.

### 👿 Cults, Rituals & Eldritch Forces
* **Cult Mechanics & Shrines** — Cult leaders recruit members (`form_cult`), who gain specialized tasks (`pray`, `heal`, `bless`, `curse`, `resurrect`). Leaders deterministicly build physical shrines near them, directing cult sermons and rites to that preferred location.
* **Entity Summoning** — Cult leaders lead collective summoning rites, gathering fellow members to generate an Entity summon charge. In keeping with the setting's Lovecraftian lore, a summoned Entity can never be destroyed by combat — not by instant-kill rolls, divine smiting, court execution, or even an Investigator or Examiner — and pursues user-defined attack or travel commands instead.
* **Permanent Insanity** — Witnessing Entity manifestations or targeted divine actions can drive non-cultist/nonbelieving agents permanently insane, forcing panicked and erratic behaviors that persist through saves and reloads.
* **Corruption Twists** — Direct whispers to a Priest can corrupt them, making them a hidden Prophet/cult leader. They rename their congregation to evoke ancient, inhuman deities while retaining their public Priest facade to avoid suspicion.
* **Defection & Mobs** — Disillusioned members defect, becoming enemies of their former cult and potentially forming anti-cult groups. High-aggression cults can form mobs to hunt down and attack nonbelievers.
* **Dreamscape** — A gated Deity ability lets the player reach into a sleeping, cult-unaligned villager's mind and plant a dream or nightmare, with lower sanity raising the odds it curdles into the latter. The same unaffiliated villagers can also nightmare on their own, odds rising with the town's ambient corruption — either way it colors the villager's private reasoning and gets brought up unprompted in their next conversation, then fades once they sleep again.
* **Forbidden Relics** — Investigations have a 16% chance to produce a physical, map-visible relic from the investigator's written findings. If these findings touch on forbidden knowledge, the author risks sanity loss, and the relic remains on the map as a permanent hazard. Unbelievers who wander within a 2.5-tile discovery radius read the relic, risking sanity loss (existential dread) or being swayed to willingly join the associated cult. Additionally, the Deity ability **Create Forbidden Relic** allows players to write a custom text and place a relic directly on the map, exposing unbelievers to an 80% chance of immediate permanent insanity. Any cultist (secret prophet, leader, or rank-and-file member) is shielded from forbidden-knowledge sanity loss entirely, whether it comes from a rumour, a relic, or a deity-placed relic — their conviction holds regardless of the source.
* **Low-Health Recovery** — An agent whose health drops below 50 is compelled to seek treatment at the clinic once their hunger and energy needs are settled, latching into recovery mode until fully healed rather than stalling just above the threshold. Sane agents are also no longer exempt from the last-resort exhaustion-sleep safety net, so insanity is no longer a guaranteed death sentence via unrecoverable exhaustion.
* **Cult Schemes** — Once per simulated day, a cult leader may devise a covert scheme that uses their own trade as cover: a farmer's tainted grain, a carpenter's hidden idol, a merchant's marked trinket, a priest's consecrated relic. An LLM only ever chooses *what kind* of tactic (plant a relic, or quietly sway nearby villagers) and *how bold* a posture to take — the engine alone determines actual potency from the leader's ambition, faith, cult size, and reputation, capped by that risk choice. The scheme isn't instant: the leader physically travels to their job building and visibly holds a multi-minute "preparing" activity there before it takes effect, giving a nearby Priest, Constable, or Examiner a small chance to notice something amiss and seed an ordinary rumour naming them — feeding the same investigation/court pipeline as any other suspicion. A planted object becomes an ordinary Forbidden Relic, so it's discovered and reacted to through the same mechanic as any other relic; a validator rejects any scheme a leader's vocation doesn't plausibly afford, with a job-flavored fallback scheme if the LLM fails twice.

### 🌫️ Environmental Decay & Weather Corruption
* **Localized Corruption Field** — Cult shrines, bound Entities, and active summoning rituals bleed a spreading, decaying corruption value into nearby tiles, giving the otherwise-static world a visible, localized consequence of the social world's own corruption.
* **Brackish Water & Blighted Crops** — Water tiles crossing a corruption threshold turn foul and brackish; farm buildings crossing it have their fields blacken and fail. Both are narrated as one-time events the first time they occur.
* **Persistent Fog** — Heavily corrupted tiles are rendered with a lingering, ambient fog overlay distinct from the global weather system.
* **Reversible Tint, Permanent Blight** — The transient tint/fog only grows near an active source and heals once a shrine loses its congregation or an Entity is gone, but **Eldritch Blight** is forever: a grass or water tile that sits at sufficiently high corruption for a sustained stretch of simulated time permanently converts into anomalous, blighted ground or brackish water, becoming a lasting scar on the map that outlasts whatever caused it.

### ⚖️ Justice & Politics
* **Resolution Courts** — When a rumour reaches everyone in town (or an authority override triggers), the village gathers at the town square for a trial. The accused delivers an LLM defense, and villagers vote to **Absolve**, **Exile** (inactive/hidden state), or **Execute** (permanent death).
* **Political Camps (Gentry vs. Commons)** — Agents are split into wealth-ranked political camps. A Selectman or high-reputation villager periodically calls town assemblies to vote on economic policies (boosting specific jobs with wealth) or banishing Investigators/Examiners.
* **Office of the Alderman** — If a cult leader converts the entire village, they can run for Alderman (requiring a unanimous vote). Seating them grants absolute decree power, overriding court majority votes and assembly policies. Gentry voters are now instinctively wary of any proposal that spends the village's funds, softening their earlier reflexive support for merchant/selectman-favoring policies.
* **Escalating Outsider Forces** — External threats trigger arrival events: **Investigators** (`🔎`) arrive at the border to investigate the cause of death after two non-exile deaths, following unresolved rumours and interviewing witnesses; **Examiners** (`⚖`) arrive to investigate cult activity if a Priest confirms multiple cultist identities. Both will confront an Entity on sight but can never destroy it. Their arrivals and deaths are now chronicled as Story Narration moments.
* **Targeted Preaching** — A cult member's `preach` action now actively seeks out and approaches the nearest convertible villager rather than only sermonizing at the shrine, closing the gap before beginning the pitch.
* **Belief-Consistent Sentencing** — A non-cultist resolution-court voter can no longer vote to punish an accusation they don't actually believe, and can only vote to execute (rather than exile) when they hold a firm, high-confidence belief in a genuinely grave claim.

### 📰 The Village Gazette
* **Level roads and timber bridges** — In the 3D view every road, path and building stands on one level, with the hills kept to open country. Rivers are crossed on wooden bridges, and brooks pass under small ones. Villagers keep to the side of the motor road except when crossing, and traffic stops only for those in its lane.
* **Monuments and water** — The town clock (which keeps the village's time), statues, a memorial obelisk, a fountain, wells, a bandstand, a horse trough and a duck pond are scattered beside the roads and footpaths. They do nothing but stand there: villagers walk round them. A village saved before they existed gets them when it is next loaded.
* **A newspaper in the village's own voice** — Alongside the omniscient, Lovecraftian chronicle (which tells what is really going on), the village has a newspaper that prints only what the village itself could know. Open it with the **Gazette** button (a count shows unread items). It is set out as a 1920s broadsheet, one edition per game day.
* **LLM-written in house styles** — The model writes each piece in the right register from a set of public facts: **news reports** for assembly votes (with the count and quotes from those for and against), court verdicts, crises that have ended and the arrival of an Investigator or Examiner; **obituaries** for every villager who dies; **tabloid pieces** for a rumour that has gone round nearly the whole village (screaming headline, "it is whispered", "sources close to the matter", never stated as fact); an **evening column, "The Day's Talk"**, posted at the end of each day: a roundup of what the village heard (deaths and killings as the village tells them, court verdicts, assembly decisions, outsiders arriving, mobs said to be gathering, and the day's liveliest rumours, including any that were retold differently), all in the language of hearsay so the player can see at a glance what happened; and a **daily column of notices and advertisements** (church notices, things for sale, lost and found) built from the villagers' real trades and places. Pieces get a headline, deck, byline and pull quote, and a photograph from the same picture-editor pipeline as the chronicle. Without the model the paper still comes out, in plain templates.
* **World-building by contrast** — Because the paper cannot print secrets, the gap between the Gazette and the Chronicle is part of the story: a priest's quiet corruption is a hidden chronicle entry while the Gazette runs a notice for evening prayers.

### 📜 Story Narration
* **Chronicle photographs** — In the 3D view every chronicle story gets a picture taken from the game's own scene. After the story is narrated, the LLM acts as the picture editor: it chooses what to photograph (from the buildings and villagers that actually exist), who else stands in frame, the framing, the angle (a low angle for looming dread, a high one for a scene), which side of a building, the hour, the weather and a newspaper-style caption. The engine then renders that shot, lifts it for exposure, and develops it into a sepia photograph with grain and a vignette. The picture appears in the story popup (a "developing the plate" placeholder first) and in the Village Chronicle log. The 2D view has no camera to direct, so it shows text only. A story that ends up with no picture says so in the chronicle log, with the reason and a **Take picture** button. A story about a villager is always a portrait of them, taken on their doorstep if they are indoors, and any chronicle picture can be taken again with **Retake picture**. When a chronicle story touches the powers the village prays to, something shows on the plate behind the scene: each god has its own shape, Cthulhu rises for the sea's bargain and the shared dream, and the village newspaper never prints any of them.
* **Village Chronicle Moments** — Beyond cult foundings, corruptions, and blights, the chronicle now narrates a deity-placed relic's manifestation, a cult leader's unanimous election as Alderman (with the dramatic irony of a village unknowingly elevating a hidden cultist), an Investigator or Examiner's arrival and death, the village's last unconverted soul disappearing (**The Village That Remains**), a cult leader left as the sole living survivor, and the extinction of every cult that ever rose in the village. The end of each individual cult or congregation is told too, with what became of its members. An entry the model cannot write is still recorded, as its bare facts.
* **Entity Manifestation Shock** — Successfully summoning an Entity now instantly saturates the entire map's corruption to maximum, rather than only spreading outward from the summoning site over time.

### 🌍 The 3D World (Three.js)
* **Traffic of the period** — One tarmac road runs through the village, with a faded centre line; a network of narrow cobbled footpaths wanders from every door to the road and across the grass between the church, inn, market and homes. Vehicles of the 1920s use them: a Model T touring car, a Ford TT lorry, a doctor's coupé and now and then a horse and cart. They follow the road's bends, keep to the right, slow for rain, stop for villagers standing in the road and for the vehicle ahead, and come and go by the edge of the map. Traffic thins at night and stops in a storm. Drawn only (3D view), no effect on the simulation.
* **Procedural 1920s village** — Clapboard houses with gambrel roofs, a white-steepled meetinghouse, a soldier's monument in the town square, gas lamps, fences and market stalls, all built from low-poly geometry with no image assets.
* **Real terrain** — Hills with levelled pads under buildings, graded roads that wind sensibly down slopes, forests and clearings, rocks, streams with reeds, and bridges where a road crosses water. Heights are render-only: the simulation grid stays flat.
* **Biomes** — Each village generates as one of: *river*, *lake*, *river & lake*, or *marsh* (force one with `?biome=`).
* **Weather and wetness** — Rain, storms and snow, with wet sheen on every surface, rain puddles that collect and ripple, and villagers who put up umbrellas or hunch against the weather.
* **Day and night** — Sun, moon and stars; lit windows; gas lamps with ground glow and real lights; and villagers who carry lanterns or torches after dark (the lights nearest the camera are real, the rest are glow sprites).
* **Doors** — Villagers walk to the front of a building, the door swings open, and they step through; a new village starts with everyone indoors in their own homes.
* **Cosmic horror made visible** — Tile corruption, a collapsing sky and ground at 100% corruption, a towering Entity with a sigil, and world-event looks (snow, dust, spores, crows, wisps, golden motes).
* **Performance** — Instanced scenery chunked in 15-tile cells with frustum culling, level-of-detail at far zoom, and conservative defaults on touch devices (no shadows, fewer lights, capped pixel ratio). If WebGL is unavailable the game falls back to the Phaser 2D renderer and says why; `?diag=1` shows what the browser supports.

### 🧭 Pathfinding & Movement
* **8-way A\*** with a binary heap, cheaper roads, exact string-pulling (a supercover line test) and no corner cutting.
* **Buildings are closed rooms** — they can only be entered through the door in the middle of the south wall, and the generator clears trees and water in front of every door. Agents never walk through walls.
* **Work means going to work** — a working villager travels to their job building; conversations and encounters are throttled (at most six talkers, none while the LLM is saturated, none for 45 minutes after an assembly or court) so the square empties after a vote instead of jamming up.

### 😵 Madness & the Entity
* Any villager who sees the Entity in the open (within 10 tiles, not behind walls) loses all sanity and rolls a **d10** on a table of permanent afflictions: amnesia, catatonia, hysteria, paralysing terror, mania, paranoia, homicidal rage, worship frenzy, suicidal despair, or hallucination. The roll shows in the event log and in a tag on the villager's card, and the result is fed into the LLM prompt so the villager is played accordingly.

### 📰 World Events & Faction Intrigue
* **The narrative director** advances the story on its own. Every few days a calamity or a stroke of fortune befalls the village — **famine, drought, plague, harsh winter, an omen, or a bountiful harvest** — and the assembly votes on how to meet it. Passing or rejecting the proposal changes village-wide conditions (hunger and energy rates, passive healing, HP and sanity drain) and has visible effects on the world.
* **The Mythos events** — As the village falls (corruption, deaths, cults, days), stranger events join the pool, each borrowed from a figure of the Mythos and built from systems the village already has. They arrive on their own and need no hand from the player. Crucially, they are not policy problems: the assembly's answer is only half the story. Some events never go to a vote at all (nobody can think what to put to one); when the village does vote to act, the real outcome is rolled apart from the vote, and the village only learns what its answer was worth some hours later. A measure may work, change nothing, make things worse, or be answered by something stranger:
  * **The Same Dream** *(Cthulhu)* — every sleeper dreams the same drowned city, night after night. If the assembly does not keep a vigil, the most shaken dreamers wake as believers and join a cult (an existing one, or a new Congregation of the Sleeper).
  * **The Stranger in the Black Coat** *(Nyarlathotep)* — a charming visitor whispers rumours, starts quarrels and rallies camps against each other; if he is not turned out, the Gentry and Commons are left permanently estranged.
  * **The Open Place** *(Yog-Sothoth)* — space and time slip: villagers are found far from where they were, hours older, the weather flickers, and a violet column of light marks the spot.
  * **The Colour in the Field** *(the Colour out of Space)* — a stone falls on the farm and a magenta decay spreads out from it, sickening everyone nearby and, left alone, permanently blighting the land. Burning the farm may do nothing, or spread the ash.
  * **The Wrong Mind** *(the Great Race of Yith)* — one villager wakes as someone else: a new trade, no memory of their neighbours, strange questions. Days later they are themselves again, remembering nothing.
  * **The Tide's Bargain** *(Dagon)* — the nets fill and every table is laden. If the village accepts, the pact is permanent: every couple of days another villager changes (cold green skin, sea-stained coat, drawn to the water at night), up to two in five. If it refuses, the sea takes its tithe anyway a day and a half later, and none of the plenty comes with it.
* **Faction plots** — Every couple of days the most ambitious member of the Gentry or the Commons schemes against the rival camp: **smearing** a respected rival with a rumour, **sabotaging** their trade, or **rigging** the next vote by binding their camp to vote as a bloc.
* **LLM-written, template-backed** — The game fixes the mechanics; the LLM (guided JSON) writes the story around them, and plain templates stand in when it is unavailable.
* **Healthy villagers** — Fed and rested villagers slowly regenerate, hunger signs are scaled by the current food situation, and meals come from the tavern, market or farm, so HP and starvation no longer spiral inevitably into death.

### 🔊 Sound & Music
* **All synthesised** — Everything is generated with WebAudio at runtime; there are no audio files to download.
* **UI sounds** — Wooden clicks, chimes that rise and fall as panels open and close, a gavel for votes, a tolling bell for deaths, a gong for crises, a rising wail for madness and a deep boom for the Entity.
* **Adaptive score** — At the start, a 1920s-40s swing band plays: walking upright bass, comping piano, muted trumpet playing bebop-style phrases, a brass section, and brushes on a swung ride, over a faint shellac crackle. As the village falls (corruption, deaths, madness, the Entity, the number of days) the band slows towards a crawl, the swing straightens, the notes go wrong and out of tune, the drums drop out, and a drone, dissonance and a heartbeat fade in. The drone is silent until dread begins to build.
* **When the church falls** — The moment the Church of Christ is refounded under a hidden name (its priest corrupted and the whole flock turned cultist), the music changes drastically at once: the band stops dead with a dragged needle, an organ cluster blasts out and the church bell tolls three times, flat. From then on the swing band is only a ghost of itself at a funeral crawl (the drums and horns are gone), and a corrupted organ, a wordless choir and a slow tolling bell, a tritone apart, hold the score, which can never lighten past a deep dread again.
* **Ambience** — Wind, rain and storms, night crickets and daytime birdsong. Each lightning strike brings thunder: a sharp crack and a boom when it is close, a later, duller roll when it is far off.
* **Controls** — The **Options** button in the Simulation Controls panel (the Controls tab on mobile) opens an options screen with a **3D / 2D view switch** (the page reloads and your village is kept; the choice is remembered) and a Sound on/off switch with Music and Effects volume sliders; `M` mutes. Close it with ×, Esc or a click outside. Settings are remembered. Audio starts on the first click, tap or key press, as browsers require.

### 💾 Saves & the Village's End
* **Sessions and saves** — **Options → Save…** writes the whole village (world, every villager, every system, the event log and the story so far) to the save service. A village's first save starts a named **session**, and later saves join it until the village is reset or another session's save is loaded. **Options → Load…** lists the sessions, which can be renamed or deleted, and starts the village from the save you pick.
* **Autosave** — off by default. Turn it on under **Options** and choose the interval to run long experiments: the village is saved into its session as it goes (the newest 6 autosaves are kept, plus the first of each game day for the last 60), and once more when it ends. The tab must stay visible, since browsers pause the simulation in a hidden one.
* **The voice and the longing** — a cult leader you have spoken to (as a god) or whispered to wants to hear you again. A god's notice costs sanity. The model decides in its own words what will bring the voice back and names deeds toward it (preaching, recruiting, stories, rites, a shrine, violence, a sacrifice, orders to followers); silence makes them reconsider, and if you do answer they believe it worked. Long silence can also bring despair (which a friend or a priest can lift, and which can end in suicide), a murderous rage, turning from the faith, or the summoning ritual (a leader calling something that will come in their god's place). A leader can make a relic, such as a diary of mad scrawlings. A relic a villager makes (a leader's, a scheme's, an investigator's notes) does nothing until you **bless** it from the god powers, adding your own lines if you like. A blessed relic strengthens its own cult (faith and a passing blessing); anyone else who handles it must pass a sanity check, and loses some either way, again each day they linger by it. A forsaken leader may instead begin the summoning ritual, and a sacrifice made within the day brings the others to it without being sought out. Even the faithful lose 1 to 5 sanity looking into a potent relic. A cultist's mind does not break: they never turn insane, and at no sanity they are wholly devoted to the cult. A new village begins with some couples already married or walking out. Ties wear over time: despair and grief, a cult standing between two people, and opposing politics each cool how villagers feel (cult rivalry can make enemies; politics alone cannot), with spouses and partners holding on longer. Members who have neither heard the voice nor held a relic obey less readily and may drift away. The monitor's **Social order** tab shows what each believes.
* **Village monitor** — a button in the debug panel (**F1**) opens charts of the village: population, sanity, factions, cults and friendships over time; a **Sanity** tab showing why each villager's sanity is what it is (every loss and gain with its cause, totals by cause and by villager, failed checks, and a link from each change to the timeline event behind it; recorded from when this version first runs); a relationship diagram with friendships, enmities, marriages and romances; and the social order (factions, cults, reputation, wealth, regard, and a who-feels-what grid). History is sampled each game hour and saved with the village. A **Rumours** tab traces each story: a version tree with the changed words marked, who told whom, belief over time, who passes stories on and who alters them, and a who-believes-what grid. Up to 200 versions are kept, including ones the village has since forgotten. A **Model calls** tab watches the language model, per villager and per kind of query: latency, failures, unanswered requests, retries, queue waits, replies that were broken, invented an action, mood or target, or slipped into another script, when the game fell back on its own rules, and how often every villager was waiting at once (a queue lock). Recent calls can be opened to read the reply. A **Timeline** tab draws the village's storylines like a git graph (cults, a leader's voice, relics, rumours, court cases and votes, world events, romances), ongoing and finished; choose a point for what happened and the Chronicle and Gazette pieces written about it. It keeps the last 1,200 notable events and starts recording when this version first runs.
* **The empty village** — when every resident is dead or has been driven out (visiting investigators and the summoned Entity do not count), the simulation stops and cannot be resumed unless someone is brought back.
* **The story is part of the save** — The chronicle, the village paper, the narrative director's world events and plots, the news desk's record and the chronicle pictures all travel with a save, and entries still being written when you save are written again after you load. Between visits the page also keeps the village in browser storage, as it always did.
* **A village that can end** — The run ends when every living villager is a cultist (*The Village That Remains*), when one cult leader is the last soul alive, or when no one is left. The village pauses and a banner asks you to save the ending. *The Last Cult Falls* is a milestone, not an end.
* **Chronicle export** — `GET /api/runs/{id}/chronicle.md` returns every entry a village has written as Markdown. See [`server/README.md`](server/README.md).

### 🖥️ Interface & Debugging
* **Rumour & Belief Tracker** — A collapsible left-side HUD displaying active/archived claims, reach, source credibility, individual agent stances, and a live timeline of private thoughts.
* **Visual Role Badges** — Agent overlays and lists display unique icons for Prophets (`✦`), Investigators (`🔎`), Examiners (`⚖`), and Entities (`☠`).
* **Detailed Agent Inspect Tool** — Full state inspector showcasing needs, personality, memory summaries, active behaviors, and relationship charts.
* **1920s UI theme** — A period gazette look shared by every panel, with less text, procedural portrait avatars next to each villager (generated from their traits, not drawn by hand), and labelled, stacked HP and Sanity bars. A crisis line in the HUD shows any world event in progress.
* **Mobile layout** — On phones, foldables and other touch screens the panels become bottom sheets chosen from a nav bar, and the map keeps the whole screen (pinch to zoom, drag to pan).
* **A queue that cannot wedge** — If every villager is waiting on the model and nothing has come back for 90 seconds (a hung request, or a model that has stopped answering), a watchdog cancels the stuck requests, resets the scheduler, has most waiting villagers do something sensible by habit (eat if hungry, sleep, rest, or work), and restarts the model's queue a couple of requests at a time. The **Unstick** button (Options, under Troubleshooting) does the same on demand.
* **Simulation controls** — Speed adjustment, pause/resume (Space), an Options screen (view, sound, Save and Load), and F1 Debug console.
* **Log export** — Expose and download all simulated events with causation chains as JSON/CSV.
* **2D fallback renderer** — The original Phaser renderer (tileset art, particle rain, soft shadows) is still available with `?renderer=2d` and is used automatically when WebGL cannot be created.

---

## 🛠️ Tech Stack

* **TypeScript 6.0 + Vite 8** — Fast compilation and development iteration.
* **Three.js 0.180** — The primary 3D renderer (`src/rendering3d`): terrain, buildings, villagers, atmosphere, wetness, event visuals and labels, all procedural.
* **Phaser 3** — The fallback 2D renderer, with a baked tile texture, pooled labels, particle rain and the Kenney "Tiny Town" tileset (CC0, `public/tiles/`).
* **WebAudio** — Synthesised UI sounds, a generative score and ambience (`src/audio`); no audio assets.
* **OpenAI-Compatible API Interface** — Built to interact with local LLMs (vLLM, LM Studio, Ollama), including guided-JSON structured output.
* **FastAPI + SQLite save service** — `server/`, the only part that is not TypeScript. Optional: without it the game still runs from browser storage, it just cannot save or load by name.
* **Custom A\* Pathfinding** — 8-way, door-aware, with exact path smoothing.
* **Two runtime dependencies** — Three.js and Phaser; everything else is hand-rolled.

---

## 🚀 Quick Start

### Prerequisites
1. **Local LLM server** running (LM Studio or OpenAI-compatible endpoint).
2. **Node.js 18+**

### Installation
```bash
npm install
npm run dev
```

Open the local Vite URL (e.g., `http://localhost:5173`). By default the app calls the LLM on its own origin, so when running `npm run dev` point it at your server with `?llm=http://HOST:PORT`.

Production: `npm run build` produces `dist/`. Serve it from any static host and proxy `/v1/` to your LLM server on the same origin (no CORS, and the LLM is never exposed directly).

### Save service

Needed only for Options → Save / Load.

```bash
npm run server        # = bash server/run.sh; creates server/.venv on first run, listens on :8765
```

`npm run dev` and `vite preview` proxy `/api` to `127.0.0.1:8765` (override with `VILLAGE_API=http://host:port`). Behind any other web server, proxy `/api/` to the service with a large body limit (`client_max_body_size 256m` in nginx; saves are gzip'd JSON). Or point the page at it directly with `?api=http://HOST:8765`. Settings (`VILLAGE_DB`, `VILLAGE_PORT`, `VILLAGE_STATIC_DIR`, `VILLAGE_CORS`) and the full API are in [`server/README.md`](server/README.md). The service has no authentication: keep it on a trusted network.

**Example deployment (an Alpine LXC container):** nginx serves `/var/www/ai-town` and proxies `/v1/` to a local vLLM server and `/api/` to the save service on `127.0.0.1:8765`. The service is the OpenRC unit `village-server` (user `village`, code in `/opt/village-server`, venv `/opt/village-server/.venv`, database `/var/lib/village/village.db`, log `/var/log/village-server.log`). To update: copy the new `dist/` into `/var/www/ai-town`; for server changes, unpack `server/app` into `/opt/village-server` and `rc-service village-server restart`. Back up the database file to back up every save.

### URL parameters

| Parameter | Effect |
|-----------|--------|
| `?llm=URL` | LLM endpoint (default: the page's own origin) |
| `?model=NAME` | LLM model name (default: the first model the server lists at `/v1/models`) |
| `?api=URL` | Save service base URL (default: the page's own origin, `/api`) |
| `?renderer=2d` / `3d` | Force the Phaser 2D or the Three.js 3D renderer (overrides the choice saved from the Options screen) |
| `?biome=river\|lake\|river_lake\|marsh` | Force the world's water biome |
| `?hour=N` | Start at hour N (0–23) of the day |
| `?shadows=0\|1` | Force shadows off or on (touch devices default to off) |
| `?lowpower=1` | Lighter rendering for weak GPUs |
| `?diag=1` | Show a WebGL diagnostics page instead of the game |
| `?autopilot=0` | Turn off the automatic scenario driver |
| `?capture=1` | Expose `__sim`, `__r3d`, `__cam`, `__world`, `__nav`, `__audio` on `window` for testing |

---

## ⚙️ Configuration

Modify config parameters in [src/main.ts](./src/main.ts):

| Setting | Default / Value | Description |
|---------|-----------------|-------------|
| `llmEndpoint` | the page's origin (or `?llm=`) | LLM server base URL (OpenAI-compatible `/v1`) |
| `llmModel` | the server's first model (from `/v1/models`), or `?model=NAME` | LLM model identifier as served |
| `agentCount` | `10` | Number of living agents initialized |
| `mapWidth` / `mapHeight` | `60` / `40` | Grid tile dimensions |
| `tileSize` | `32` | Grid size in pixels (2D renderer) |
| `conversationChanceMultiplier` | `2` | Multiplier for greeting unfamiliar agents |
| `rumourPropagationMultiplier` | `2` | Scales rumor-driven encounter probability & mutations |
| `inventedRumourProbability` | `0.01` | Probability of conversation creating a new rumor |
| `rumourExtremeBeliefProbability` | `0.2` | Chance of locking into full belief/denial on first exposure |
| `memoryBufferSize` | `25` | Number of events preserved in recent memory |

---

## 🎮 Controls

| Key | Action |
|-----|--------|
| **WASD / Arrows** | Pan camera (clamped to the map's edges, with extra room on all four sides so the map doesn't end up hidden under the fixed GUI panels) |
| **+ / -** | Zoom in / out (zooming out stops once the whole map fits the viewport) |
| **1-9** | Follow agent by index |
| **Space** | Pause / resume simulation |
| **M** | Mute / unmute sound |
| **F1** | Toggle debug overlay |
| **Click / tap** | Select agent to inspect |
| **Drag / pinch** | Pan / zoom (touch) |

---

## 📐 Architecture & Structure

`server/` (FastAPI + SQLite save service: `app/main.py` routes, `app/db.py` storage, `tests/`) sits beside `src/`; see [`server/README.md`](server/README.md).

```
ai-town/
├── src/
│   ├── types/index.ts                 # Shared TypeScript interfaces & types
│   ├── world/World.ts                 # Grid generation, biomes, buildings, doors, clearance logic
│   ├── agent/
│   │   ├── Agent.ts                   # Agent parameters, needs, traits, memory, movement
│   │   ├── AgentManager.ts            # Thin orchestrator: wiring, main loop, snapshot save/restore
│   │   ├── WorldConditions.ts         # Village-wide modifiers set by world events
│   │   └── systems/                   # Extracted subsystems (see below)
│   │       ├── RumourSystem.ts        # Rumour creation, propagation, belief, investigation
│   │       ├── CultSystem.ts          # Cult formation, leadership, conversion, shrines, mobs
│   │       ├── ReligionSystem.ts      # Faith, prophets, revelations, deity chat & abilities
│   │       ├── JusticeSystem.ts       # Resolution courts: defense, votes, verdicts
│   │       ├── PoliticalSystem.ts     # Gentry/Commons camps, policy votes, Alderman, bribery
│   │       ├── NarrativeSystem.ts     # World events (famine, drought...) and faction plots
│   │       ├── MythosEvents.ts        # The Mythos events: shared dreams, the Stranger, the Gate, the Colour, the Wrong Mind, the Tide's Bargain
│   │       ├── NewsDesk.ts            # The village paper's newsroom: what is news, and what the public knows
│   │       ├── MadnessSystem.ts       # The d10 madness table for those who see the Entity
│   │       ├── ScheduleSystem.ts      # Daily plans, activity blocks, idle/weather/exhaustion handling
│   │       ├── DecisionEngine.ts      # LLM decision queue & the action dispatcher
│   │       ├── SocialSystem.ts        # Encounters, conversation batching, talker limits
│   │       ├── OutsiderSystem.ts      # Investigator/Examiner spawning & combat
│   │       ├── StorySystem.ts         # Narrates major story moments
│   │       ├── EnvironmentSystem.ts   # Localized tile corruption from cult/entity/ritual activity
│   │       ├── RelicSystem.ts         # Forbidden relic creation, discovery & deity relic placement
│   │       ├── SchemeValidator.ts     # Validates LLM-proposed Cult Scheme output
│   │       └── SystemDeps.ts          # Shared dependency-injection interface between systems
│   ├── ai/
│   │   ├── AIProvider.ts              # OpenAI HTTP client, guided-JSON helpers & markdown stripping
│   │   └── PromptBuilder.ts           # Prompt engineering and instruction building
│   ├── simulation/SimulationManager.ts # Central game loop, tick updates, weather, audio feed
│   ├── rendering3d/                   # The Three.js renderer
│   │   ├── Renderer3D.ts              # Scene, camera, picking, frame loop, fallback notices
│   │   ├── Terrain.ts                 # Hills, roads, streams, forests, rocks, bridges, LOD & culling
│   │   ├── Buildings.ts               # Procedural 1920s buildings, doors, props
│   │   ├── Agents.ts                  # Villager figures, doors, weather, lanterns, the Entity
│   │   ├── Atmosphere.ts              # Sun/moon/sky, fog, weather, lamps and lights, collapse look
│   │   ├── Wetness.ts                 # Wet sheen, puddles and rain rings
│   │   ├── PathTextures.ts            # Cobble and earth path textures
│   │   ├── EventVisuals.ts            # Visuals for world events
│   │   ├── Labels.ts, labels.css      # In-world name and status labels
│   │   └── util.ts                    # Heightfield, ground height, shared helpers
│   ├── rendering/                     # 2D fallback renderer and the DOM panels
│   │   ├── Renderer.ts                # Picks 3D or 2D, reports why, retries
│   │   ├── RendererNotice.ts          # "Showing 2D because..." notice
│   │   ├── TownScene.ts, Camera.ts, WeatherEffects.ts   # Phaser 2D scene & camera
│   │   ├── HUDPanel.ts                # World-state readout and crisis line
│   │   ├── OptionsPanel.ts            # Options screen (3D/2D view, Save and Load buttons, sound on/off, music and effects volume)
│   │   ├── SavesPanel.ts              # Save (named, timestamp default) and Load (pick from all saves) dialogs; the village-ending banner
│   │   ├── DebugOverlay.ts            # Agent cards, controls, whispers & JSON/CSV log export
│   │   ├── avatar.ts                  # Procedural villager portraits
│   │   ├── ConversationPanel.ts, CourtPanel.ts, PolicyPanel.ts
│   │   ├── StoryNarrationPanel.ts, StoryLogPanel.ts, GazettePanel.ts, RelicInfoPanel.ts
│   │   ├── ChronicleImages.ts         # Chronicle picture store and the photographic "developing" step
│   │   └── LLMErrorPanel.ts, DeityChatPanel.ts
│   ├── persistence/BackendClient.ts   # Browser side of the save service (never throws; no service means no saving)
│   ├── audio/AudioManager.ts          # Synthesised UI sounds, adaptive jazz score, ambience
│   ├── mobile/                        # Bottom-sheet layout for touch screens
│   │   ├── MobileLayout.ts
│   │   └── mobile.css
│   ├── interaction/                   # EventBus, agent/world interactions, conversations
│   ├── utils/
│   │   ├── AStarPathfinder.ts         # Door-aware 8-way A* with string-pulling
│   │   ├── RumourRules.ts, ForbiddenKnowledgeRules.ts, PolicyRules.ts, JobIcons.ts
│   ├── diag.ts                        # ?diag=1 WebGL diagnostics page
│   ├── theme.css                      # The 1920s UI theme
│   └── main.ts                        # Main launcher and config setup
```

Refer to [SOCIAL.md](./SOCIAL.md) and [AGENTS.md](./AGENTS.md) for deeper implementation and feature documentation.
