import { API_BASE_URL } from '../../../config/api'

export type ElectricalCircuit = {
  id: string
  label: string
  color: string
}

export type ElectricalPort = {
  id: string
  kind: string
  label: string
  circuit: string
  height_ratio: number
  load: string
  position: [number, number]
  wall_position: [number, number]
}

export type ElectricalRoute = {
  id: string
  port_id: string
  kind: string
  label: string
  circuit: string
  height_ratio: number
  points: [number, number][]
}

export type ElectricalPlan = {
  ok: true
  method: string
  mask: {
    width: number
    height: number
    bounds: [number, number, number, number]
  }
  source_panel: {
    label: string
    position: [number, number]
    height_ratio: number
  }
  circuits: ElectricalCircuit[]
  ports: ElectricalPort[]
  routes: ElectricalRoute[]
  notes: string[]
}

export async function fetchElectricalPlan(version?: number): Promise<ElectricalPlan> {
  const suffix = version ? `?t=${version}` : ''
  const res = await fetch(`${API_BASE_URL}/api/electrical-plan${suffix}`)
  const data: unknown = await res.json()
  if (!res.ok) {
    const obj = data as { error?: unknown }
    throw new Error(typeof obj.error === 'string' ? obj.error : `HTTP ${res.status}`)
  }
  return data as ElectricalPlan
}
