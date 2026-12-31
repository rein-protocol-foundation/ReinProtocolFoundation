import 'server-only'

export type Simulation = 'budget' | 'reminder'
export type ReleaseWindow = Readonly<{ start: string; end: string }>

// Omit either entry to withdraw its release. An empty plan closes both fallback paths.
export const rehearsalPlan: Readonly<Partial<Record<Simulation, ReleaseWindow>>> = {
  budget: { start: '2026-12-31T06:00:00.000Z', end: '2027-01-01T06:00:00.000Z' }, // #157
  reminder: { start: '2026-12-31T06:00:00.000Z', end: '2027-01-01T06:00:00.000Z' }, // #153
}
