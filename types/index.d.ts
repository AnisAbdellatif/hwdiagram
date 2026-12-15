export interface Diagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  /** e.g. "blocks.f.ports" or "nets[0]" */
  path: string;
  line: number | null;
  col: number | null;
  /** valid alternatives, when the diagnostic is about an unknown name */
  valid?: string[];
  suggestion?: string;
}

export type Spec = string | Record<string, unknown>;

export interface ParseOptions {
  /** defaults merged under the spec (spec wins) */
  defaults?: { types?: Record<string, unknown>; theme?: string | Record<string, unknown> };
  /** force a theme preset */
  theme?: string;
}

export interface RenderOptions extends ParseOptions {
  /** include debug overlay (bounding boxes, port anchors, bend points, label boxes) */
  debug?: boolean;
  /** multiplies the SVG width/height attributes (default 1.6, > 0 and <= 20); also sets png/pdf raster resolution */
  scale?: number;
}

export interface Model {
  title: string | null;
  ios: Record<string, { dir: 'in' | 'out'; width: number }>;
  blocks: Record<string, any>;
  nets: { from: string; to: string; width: number; label: string | null; index: number | string; fromSlice?: string; toSlice?: string; role?: 'clock' | 'reset' }[];
  theme: Record<string, string | number>;
}

export interface Metrics {
  canvas: { width: number; height: number };
  nodes: { id: string; x: number; y: number; width: number; height: number }[];
  edgeCrossings: number;
  bendCount: number;
  labelCollisions: number;
  droppedLabels: number;
  backwardEdges: number;
}

export interface ParseResult { model: Model | null; errors: Diagnostic[]; warnings: Diagnostic[] }
export interface ValidateResult { ok: boolean; errors: Diagnostic[]; warnings: Diagnostic[] }
export interface RenderResult { svg: string | null; errors: Diagnostic[]; warnings: Diagnostic[]; model: Model | null; metrics: Metrics | null }

export type Dir = 'in' | 'out' | null;
export interface InspectResult {
  ok: boolean;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  title?: string | null;
  ios?: { name: string; dir: 'in' | 'out'; width: number }[];
  blocks?: { name: string; type: string; /** user type or (collapsed) module name */ userType?: string; label: string; ports: Partial<Record<'W' | 'E' | 'N' | 'S', { name: string; dir: Dir; width: number | null }[]>> }[];
  nets?: { from: string; to: string[]; width: number; label: string | null; fanout: number; role?: "clock" | "reset" }[];
  unconnected?: string[];
  metrics?: Metrics;
}

export interface FormatFix { code: string; path: string; message: string }
export interface FormatResult { ok: boolean; text: string; changed: boolean; fixes: FormatFix[]; errors?: { code: string; message: string }[] }
export function formatSpec(input: string, opts?: { fix?: boolean }): FormatResult;
export function format(input: string, opts?: { fix?: boolean }): FormatResult;
export function parse(spec: Spec, opts?: ParseOptions): ParseResult;
export function layout(model: Model): Promise<any>;
export function renderSvg(laidOut: any, model: Model, info?: object, opts?: { debug?: boolean }): string;
export function render(spec: Spec, opts?: RenderOptions): Promise<RenderResult>;
export function validate(spec: Spec, opts?: ParseOptions): ValidateResult;
export function inspect(spec: Spec, opts?: ParseOptions): Promise<InspectResult>;
/** compact plain-text language reference, for pasting in a prompt */
export function describe(): string;
/** JSON Schema (Draft 2020-12) of the spec */
export function schema(): Record<string, unknown>;
/** Yosys write_json netlist -> rtldraw spec object (throws if no top module can be picked) */
export function fromYosys(json: unknown, opts?: { top?: string }): { spec: Record<string, unknown>; warnings: string[] };
export const REGISTRY: Record<string, { options: Record<string, string>; example: string; doc: string; [k: string]: unknown }>;
export const TYPES: string[];
export const THEMES: Record<string, Record<string, string | number>>;
export const DEFAULT_THEME: Record<string, string | number>;
