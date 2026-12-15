import type { ChatMessage } from '@aisling/core'
import type { EvidenceRef, NoteV2 } from './memory-database/store'
import type { NoteFormationContext, OperationProposal } from './note-formation-contract.mjs'

export type ObservationGrant = NonNullable<import('@aisling/core').PlatformConfig['memory']['observation']>
export type ObservationEvidenceRef = EvidenceRef & { sessionId: `desktop-observation-${string}` }
export type ObservedState = { value: string; firstAt: number; lastAt: number; firstSequence: number; lastSequence: number; count: number }
export type ObservationSource = { kind: 'foreground-window' | 'desktop-window'; app: string; title: string; field?: string;
  states: ObservedState[]; endedBy?: 'window-changed' | 'sampling-gap' }
type Ground = { ref: EvidenceRef; text: string; at?: number }
export type ObservationFormationSource = { ref: ObservationEvidenceRef; source: ObservationSource; reports: Ground[];
  candidates: Array<{ note: NoteV2; grounds: Ground[] }> }
export const observationSubject: 'desktop-display'
export const observationKey: string
export const observationRetentionMs: number
export const observationLimit: number
export const observationGapMs: number
export const observationIntervalMs: number
export function observationTerms(text: string): string[]
export function isObservationRef(ref: unknown): ref is ObservationEvidenceRef
export function isObservationId(id: unknown): boolean
export function observationLine(row: ObservationSource, position: number): { sampleIndex: number; lineIndex: number; text: string } | undefined
export function observationGrant(value: unknown, recipient: string | undefined): ObservationGrant | undefined
export function observationField(value: unknown, max: number): string | undefined
export function observationText(value: unknown): string | undefined
export function validObservation(row: unknown): boolean
export function validObservationMeaning(note: unknown, sources: unknown[]): boolean
export function observationContext(ref: ObservationEvidenceRef, source: ObservationSource, reports?: Ground[],
  candidates?: ObservationFormationSource['candidates']): NoteFormationContext
export function observationPrompt(observation: ObservationFormationSource): ChatMessage[]
export function observationProposals(raw: string, observation: ObservationFormationSource, allowLegacy?: boolean): OperationProposal[]
