import { Agent } from '@/agent/Agent'
import { RelationshipType } from '@/types'
import type { SystemDeps } from '@/agent/systems/SystemDeps'

// Politics can turn deadly. A villager of one camp whose mind has gone, and who holds a grudge against one of the
// other, may stop weighing it. The thinner the sanity, the sooner, and the less they care who is looking: a violent
// act of the moment, done where it happens. (A clear mind that hates just as much plots; see ObsessionSystem.)
const BREAKING_POINT = 35
const SEEK_RADIUS = 14
const REACH = 2

export class GrudgeMurder {
  private lastHour = -1
  private lastKillDay = -9
  private bent = new Map<string, string>() // killer id -> who they have set their mind on

  constructor(private deps: SystemDeps) {}

  private enemyOf(agent: Agent): Agent | undefined {
    const camp = agent.state.politicalCamp
    if (!camp) return undefined
    return this.deps.getAgents().find((a) => a.state.alive && !a.state.demon && !a.state.outsider && a !== agent &&
      a.state.politicalCamp && a.state.politicalCamp !== camp &&
      (agent.state.grudges.includes(a.state.id) || agent.state.relationships.some((r) => r.agentId === a.state.id && r.type === RelationshipType.ENEMY && r.strength < 25)))
  }

  public update(): void {
    const now = this.deps.getAbsoluteMinute()
    const day = Math.floor(now / 1440)
    if (this.deps.isCourtActive()) return
    const hourly = Math.floor(now / 60) !== this.lastHour
    this.lastHour = Math.floor(now / 60)
    for (const agent of this.deps.getAgents()) {
      if (!agent.state.alive || agent.state.demon || agent.state.outsider || agent.state.sanity >= BREAKING_POINT) { this.bent.delete(agent.state.id); continue }
      const set = this.bent.get(agent.state.id)
      let victim = set ? this.deps.getAgents().find((a) => a.state.id === set && a.state.alive) : undefined
      if (!victim) {
        this.bent.delete(agent.state.id)
        if (!hourly || day - this.lastKillDay < 1) continue
        // each hour, a chance that grows as the mind goes
        if (Math.random() > 0.04 * (1 - agent.state.sanity / BREAKING_POINT) * 3) continue
        victim = this.enemyOf(agent)
        if (!victim) continue
        this.bent.set(agent.state.id, victim.state.id)
      }
      if (agent.distanceTo(victim.state) <= REACH) {
        this.lastKillDay = day
        this.bent.delete(agent.state.id)
        this.deps.agentInteraction.handleMurder(agent, victim, this.deps.getAgents())
        continue
      }
      if (hourly || agent.state.pathIndex >= agent.state.path.length) {
        if (agent.distanceTo(victim.state) > SEEK_RADIUS * 4) { this.bent.delete(agent.state.id); continue }
        this.deps.startBlock(agent, { action: 'move', target: victim.state.name, dialogue: '', emotionalState: 'angry', durationMinutes: 30, reasoning: `${victim.state.name} must answer for it` } as never)
      }
    }
  }
}
