export type { Capability, ChatCapability, ConsciousnessCapability } from './capability'
export type { Character, CharacterInput } from './character'
export { createCharacter, findChatCapability } from './character'
export type {
  ConfigStore,
  ConsciousnessConfig,
  DesktopAwarenessConfig,
  PlatformConfig,
  SpeechConfig,
  SpeechTransport,
  VisionConfig,
  WebSearchConfig,
} from './config'
export {
  createDefaultConsciousnessConfig,
  createDefaultPlatformConfig,
  createMemoryConfigStore,
  validateAlibabaTtsEndpoint,
  DEFAULT_ALIBABA_TTS_BASE_URL,
  DEFAULT_ALIBABA_TTS_WEBSOCKET_URL,
  DEFAULT_ALIBABA_TTS_MODEL,
  DEFAULT_ALIBABA_TTS_VOICE,
  DEFAULT_OPENAI_BASE_URL,
  DEFAULT_VISION_MODEL,
} from './config'
export type { CharacterOutput, TextOutput } from './output'
export { createTextOutput } from './output'
export type {
  ChatCompletionRequest,
  ChatCompletionResult,
  ChatMessage,
  ChatProvider,
  ChatRequestTiming,
  ToolCall,
  ToolDefinition,
} from './provider'
export type { SearchResult, WebSearchProvider } from './search'
export type {
  SpeechAudio,
  SpeechCapability,
  SpeechProvider,
  SpeechRequest,
  SpeechResult,
  SpeechStreamCapability,
  SpeechStreamDescriptor,
  SpeechStreamKind,
  SpeechStreamSink,
} from './speech'
export type { Tool, ToolCapability, ToolExecutionContext, ToolObservation, ToolResult } from './tool'
export { toToolDefinition } from './tool'
export type { ImageInput, VisionCapability, VisionProvider, VisionRequest, VisualObservation } from './vision'

export type { OpenAICompatibleProviderOptions } from './providers/openai-compatible-provider'
export {
  createOpenAICompatibleProvider,
  openAIChatCompletion,
  ProviderRequestError,
} from './providers/openai-compatible-provider'
export type { OpenAICompatibleVisionOptions } from './providers/openai-compatible-vision-provider'
export { createOpenAICompatibleVisionProvider } from './providers/openai-compatible-vision-provider'
export type { AlibabaSpeechProviderOptions } from './providers/alibaba-speech-provider'
export { buildContinueTaskMessage, buildFinishTaskMessage, buildRunTaskMessage, createAlibabaSpeechProvider, pcmToWav } from './providers/alibaba-speech-provider'
export { createDuckDuckGoLiteWebSearchProvider } from './providers/duckduckgo-lite-web-search-provider'
export { createWebSearchTool } from './tools/web-search-tool'

export type {
  CharacterRuntime,
  CharacterRuntimeOptions,
  ChatRuntimeDiagnostic,
  NoteRecallContext,
  RuntimeEvent,
  TurnRecord,
  InteractionOpportunityContext, SituationContext, UserEnvironmentInput,
} from './runtime'
export { ACTIVITY_OUTPUT_TOKENS, createCharacterRuntime } from './runtime'
export type { AutonomousReplyContext, ConversationMessage } from './context'
export { createAutonomousContext, isValidTimestamp, normalizeAutonomousContext } from './context'
export type {
  AutonomousStimulus,
  DesktopActivitySnapshot,
  DesktopEvidenceSample,
  DesktopVisualEvidence,
  DesktopCandidate,
  DesktopFocusSnapshot,
  DesktopMediaSnapshot,
  CreateStimulusOptions,
  Stimulus,
  StimulusBase,
  SystemStimulus,
  UserTextStimulus,
  VisualStimulus,
} from './stimulus'
export { createAutonomousStimulus, createSystemStimulus, createUserTextStimulus, createVisualStimulus } from './stimulus'
