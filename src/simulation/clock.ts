import { ActionType, DayNightCycle, SimulationEvent, WeatherCondition, WeatherState } from '@/types'

// The village's clock and sky, shared by the game and the headless runner.
export function advanceDayNight(dayNight: DayNightCycle, deltaMs: number): void {
  dayNight.minute += (deltaMs * 0.01) / 60
  if (dayNight.minute >= 60) {
    dayNight.minute -= 60
    dayNight.hour++
  }
  if (dayNight.hour >= 24) {
    dayNight.hour = 0
    dayNight.day++
  }
  dayNight.isDaytime = dayNight.hour >= 6 && dayNight.hour < 20

  const hour = dayNight.hour + dayNight.minute / 60
  if (hour >= 7 && hour <= 17) dayNight.brightness = 1
  else if (hour > 17 && hour <= 19) dayNight.brightness = 1 - (hour - 17) * 0.4
  else if (hour >= 5 && hour < 7) dayNight.brightness = 0.2 + (hour - 5) * 0.4
  else dayNight.brightness = 0.2
}

const TEMPERATURES: Record<WeatherCondition, [number, number]> = {
  clear: [23, 31],
  cloudy: [20, 27],
  rain: [18, 24],
  storm: [17, 22],
}

function chooseWeather(): WeatherCondition {
  const roll = Math.random()
  if (roll < 0.42) return 'clear'
  if (roll < 0.7) return 'cloudy'
  if (roll < 0.92) return 'rain'
  return 'storm'
}

// null until the next change is due; `weather` is absent when the sky stays as it was.
export function advanceWeather(current: WeatherState, dayNight: DayNightCycle, nextChangeMinute: number): { nextChangeMinute: number; weather?: WeatherState } | null {
  const minute = (dayNight.day - 1) * 1440 + dayNight.hour * 60 + dayNight.minute
  if (minute < nextChangeMinute) return null
  const condition = chooseWeather()
  const next = minute + 90 + Math.random() * 150
  if (condition === current.condition) return { nextChangeMinute: next }
  const [low, high] = TEMPERATURES[condition]
  return {
    nextChangeMinute: next,
    weather: {
      condition,
      temperatureC: Math.round(low + Math.random() * (high - low)),
      hazardousOutdoors: condition === 'rain' || condition === 'storm',
      changedAtMinute: minute,
    },
  }
}

export function weatherEvent(previous: WeatherCondition, weather: WeatherState, observers: string[]): Omit<SimulationEvent, 'id' | 'timestamp'> {
  return {
    type: 'weather',
    agentId: 'world',
    actionType: ActionType.IDLE,
    outcome: weather.condition,
    description: `Weather changed from ${previous} to ${weather.condition}`,
    causationIds: [],
    worldStateDelta: { weather },
    observers,
  }
}
