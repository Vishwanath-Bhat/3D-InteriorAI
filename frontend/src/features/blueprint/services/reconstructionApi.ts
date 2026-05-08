import { API_BASE_URL } from '../../../config/api'

export type ReconstructArtifacts = {
  obj: string
  mtl: string
  features: string
  debug_overlay: string
  wall_mask: string
  floor_mask: string
  door_mask: string
  window_mask: string
  stair_mask: string
}

export type ReconstructSuccess = {
  ok: true
  artifacts: ReconstructArtifacts
  features: Record<string, unknown> | null
  log_tail: string
}

export type ReconstructFailure = {
  ok: false
  error: string
  stderr?: string
  stdout?: string
}

export async function postReconstruct(form: FormData): Promise<ReconstructSuccess | ReconstructFailure> {
  const res = await fetch(`${API_BASE_URL}/api/reconstruct`, {
    method: 'POST',
    body: form,
  })
  const data: unknown = await res.json()
  const obj = data as Record<string, unknown>
  if (!res.ok) {
    return {
      ok: false,
      error: typeof obj.error === 'string' ? obj.error : `HTTP ${res.status}`,
      stderr: typeof obj.stderr === 'string' ? obj.stderr : undefined,
      stdout: typeof obj.stdout === 'string' ? obj.stdout : undefined,
    }
  }
  return data as ReconstructSuccess
}

export function artifactUrl(path: string): string {
  if (path.startsWith('http')) return path
  return `${API_BASE_URL}${path}`
}
