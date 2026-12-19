export type Side = 'W' | 'E' | 'N' | 'S';
export type Mode = 'datapath' | 'fsm' | 'timing' | 'bitfield';
export type Layer = 'first' | 'last' | number;
export type StateShape = 'ellipse' | 'circle' | 'rounded' | 'rect';
export type GroupShape = 'rect' | 'ellipse' | 'circle';
export type ThemePreset = 'light' | 'dark' | 'mono' | 'print' | 'blueprint';

export interface Theme {
  font: string;
  stroke: string;
  bg: string;
  text: string;
  bubble: string;
  box: string;
  reg: string;
  op: string;
  gate: string;
  muted: string;
  groupFill: string;
  groupStroke: string;
  fontSize: number;
  wire: number;
  bus: number;
  [key: string]: string | number;
}

export interface Diagnostic {
  code: string;
  severity: 'error' | 'warning';
  message: string;
  /** e.g. "blocks.f.ports" or "nets[0]" */
  path: string;
  line: number | null;
  col: number | null;
  /** config file path for diagnostics originating in defaults */
  file?: string;
  /** valid alternatives (omitted when > 40 names) */
  valid?: (string | number | boolean)[];
  suggestion?: string;
  /** existing driver ref on multi-driver errors */
  driver?: string;
}

export type IoDef = number | { width: number; label?: string; side?: Side | (string & {}) };

export interface ModuleDef {
  inputs?: Record<string, IoDef>;
  outputs?: Record<string, IoDef>;
  blocks?: Record<string, Record<string, unknown>>;
  nets?: (string | Record<string, unknown>)[];
  types?: Record<string, unknown>;
  groups?: Record<string, unknown>;
}

export interface SpecObject {
  title?: string | number;
  caption?: string | number;
  notes?: string;
  mode?: Mode;
  inputs?: Record<string, IoDef>;
  outputs?: Record<string, IoDef>;
  blocks?: Record<string, Record<string, unknown>>;
  nets?: (string | Record<string, unknown>)[];
  states?: Record<string, unknown>;
  transitions?: (string | Record<string, unknown>)[];
  time?: Record<string, unknown>;
  signals?: Record<string, unknown>;
  markers?: Record<string, unknown>[];
  spans?: Record<string, unknown>[];
  arrows?: Record<string, unknown>[];
  bits?: number;
  lanes?: number;
  msbFirst?: boolean;
  order?: 'msb' | 'lsb';
  bitWidth?: number;
  legend?: boolean;
  fields?: Record<string, unknown>[];
  registers?: Record<string, unknown>[] | Record<string, Record<string, unknown>>;
  layout?: LayoutConfig;
  groups?: Record<string, unknown>;
  clock?: string;
  theme?: ThemePreset | (string & {}) | (Partial<Theme> & { preset?: ThemePreset | (string & {}) });
  types?: Record<string, unknown>;
  modules?: Record<string, ModuleDef>;
  [key: string]: unknown;
}

export type Spec = string | SpecObject | Record<string, unknown>;

export interface ParseDefaults {
  types?: Record<string, unknown>;
  theme?: ThemePreset | (string & {}) | (Partial<Theme> & { preset?: ThemePreset | (string & {}) });
}

export interface ParseOptions {
  /** defaults merged under the spec (spec wins) */
  defaults?: ParseDefaults;
  /** file path attached to config-origin diagnostics */
  defaultsFile?: string;
  /** force a theme preset (ignores config theme colours) */
  theme?: ThemePreset | (string & {});
}

export interface RenderSvgOptions {
  /** include debug overlay (bounding boxes, port anchors, bend points, dot curves, label boxes) */
  debug?: boolean;
  /** multiplies the SVG width/height attributes (default 1.6, > 0 and <= 20); PNG/PDF follow those dimensions */
  scale?: number;
  /** prefix for SVG ids (default content hash "r<digest>-"; "" keeps unprefixed ids) */
  idPrefix?: string;
  /** datapath only: draw wire hop-overs where nets of different sources cross (overrides layout.hops) */
  hops?: boolean;
}

export interface RenderOptions extends ParseOptions, RenderSvgOptions {
  /** Zoom to a block, state, group, register, timing signal or issue-N. Metrics cover the full diagram. */
  crop?: string;
  /** false returns metrics: null. Cropping may still compute metrics to resolve the target. */
  metrics?: boolean;
}

export interface InspectOptions extends ParseOptions {
  /** false skips layout and returns metrics: null */
  metrics?: boolean;
}

export interface NetStyle {
  dashed?: boolean;
  bidir?: boolean;
  thick?: boolean;
  color?: string;
}

export type LabelSide = 'left' | 'right' | 'on';
export type LoopSide = 'top' | 'right' | 'bottom' | 'left' | 'top-right' | 'bottom-right' | 'bottom-left' | 'top-left';

/** {style} of a transition: the net styles plus label and arc overrides */
export interface TransitionStyle extends NetStyle {
  /** label position along the arrow, 0 (source state) to 1 (target state) */
  pos?: number;
  /** label side, seen along the arrow; on = centred on the stroke */
  side?: LabelSide;
  /** 'auto' aligns the label with its arrow; a number is degrees (0 = horizontal); overrides layout.alignLabels */
  rotate?: 'auto' | number;
  /** final label shift in px */
  dx?: number;
  dy?: number;
  /** circular and grid engines: arc bend in degrees, positive bends left of the arrow, 0 = straight */
  bend?: number;
  /** circular and grid engines: side of the state a self-loop sits on */
  loop?: LoopSide;
}

export interface LayoutConfig {
  direction?: 'right' | 'down' | 'left' | 'up';
  density?: 'compact' | 'normal' | 'wide';
  placement?: 'straight' | 'compact';
  engine?: 'auto' | 'grid' | 'dot' | 'circular' | 'elk';
  spacing?: number;
  elk?: Record<string, string>;
  hops?: boolean;
  alignLabels?: boolean;
}

export interface ModelGroup {
  name: string;
  label: string;
  members: string[];
  shape?: GroupShape;
  fill?: string;
  stroke?: string;
  dash?: number | string;
  layer?: Layer;
}

export interface ModelIo {
  dir: 'in' | 'out';
  width: number;
  label?: string;
  side?: Side;
}

export interface ModelBlock {
  name: string;
  type: string;
  utype?: string;
  label: string;
  ports: Record<Side, string[]>;
  widths: Record<string, number>;
  portDirs: Record<string, 'in' | 'out'> | null;
  fill?: string;
  stroke?: string;
  dash?: number | string;
  size?: [number, number];
  layer?: Layer;
  invert?: string[];
  clocks?: string[];
  nc?: string[];
  notes?: string;
  [key: string]: unknown;
}

export interface ModelNet {
  from: string;
  to: string;
  width: number;
  label: string | null;
  index: number | string;
  fromSlice?: string;
  toSlice?: string;
  role?: 'clock' | 'reset';
  style?: NetStyle;
}

export interface ModelState {
  name: string;
  label: string;
  shape: StateShape;
  outputs?: string;
  initial?: true;
  accepting?: true;
  fill?: string;
  stroke?: string;
  dash?: number | string;
  layer?: Layer;
}

export interface ModelTransition {
  from: string;
  to: string;
  label: string | null;
  index: number;
  style?: TransitionStyle;
}

export interface ModelBase {
  mode: Mode;
  title: string | null;
  caption: string | null;
  notes?: string;
  theme: Record<string, string | number>;
  layout: LayoutConfig;
  groups: Record<string, ModelGroup>;
  parent: Record<string, string>;
}

export interface DatapathModel extends ModelBase {
  mode: 'datapath';
  ios: Record<string, ModelIo>;
  blocks: Record<string, ModelBlock>;
  nets: ModelNet[];
}

export interface FsmModel extends ModelBase {
  mode: 'fsm';
  states: Record<string, ModelState>;
  transitions: ModelTransition[];
  ios: Record<string, never>;
  blocks: Record<string, never>;
  nets: never[];
}

export interface TimingModel extends ModelBase {
  mode: 'timing';
  timing: {
    time: Record<string, unknown>;
    signals: Record<string, unknown>[];
    markers: Record<string, unknown>[];
    spans: Record<string, unknown>[];
    arrows: Record<string, unknown>[];
  };
  ios: Record<string, never>;
  blocks: Record<string, never>;
  nets: never[];
}

export interface BitfieldModel extends ModelBase {
  mode: 'bitfield';
  bitfield: {
    bits: number | null;
    lanes: number;
    msbFirst: boolean;
    order: 'msb' | 'lsb';
    bitWidth: number | null;
    legend: boolean;
    registers: Record<string, unknown>[];
  };
  ios: Record<string, never>;
  blocks: Record<string, never>;
  nets: never[];
}

export type Model = DatapathModel | FsmModel | TimingModel | BitfieldModel;

export interface LayoutIssue {
  code: 'wire-hits-arrow' | 'short-arrow-stem' | 'short-bubble-stub' | 'wire-hits-node' | 'collinear-overlap' | 'wire-hits-label' | 'edge-hits-state' | 'text-clip' | 'label-collision' | 'dropped-label';
  severity: 'warning';
  message: string;
  at: { x: number; y: number };
  items: string[];
  box?: { x0: number; y0: number; x1: number; y1: number };
}

export interface Metrics {
  canvas: { width: number; height: number };
  nodes: { id: string; x: number; y: number; width: number; height: number }[];
  edgeCrossings: number;
  bendCount: number;
  labelCollisions: number;
  droppedLabels: number;
  backwardEdges: number;
  /** structured post-anchor geometry issues (wire/arrow overlaps, short stems, node crossings, label collisions) */
  issues: LayoutIssue[];
  /** fsm only: where each transition label was drawn and what it overlaps */
  transitionLabels?: TransitionLabelReport[];
}

export interface TransitionLabelReport {
  /** 1-based transition index in the spec */
  transition: number;
  edge: string;
  label: string;
  /** label centre */
  x: number;
  y: number;
  /** text rotation in degrees */
  angle: number;
  /** e.g. 'state IDLE', 'label of transition #3', 'own arrow', 'arrow of transition #2', 'initial arrow of IDLE', 'group g border', 'group g title' */
  overlaps: string[];
}

export interface RenderInfo {
  labels?: { x0: number; y0: number; x1: number; y1: number; str?: string }[];
  dropped?: number;
  canvas?: { width: number; height: number };
}

export interface LayoutGraph {
  id: string;
  mode?: Mode;
  children: { id: string; x: number; y: number; width: number; height: number; [k: string]: unknown }[];
  groups?: { id: string; x: number; y: number; width: number; height: number; group: ModelGroup; [k: string]: unknown }[];
  edges: { id: string; [k: string]: unknown }[];
  selfLoops?: { stateId: string; transition: ModelTransition; indexOnState: number; x: number; y: number; width: number; height: number; state: ModelState }[];
  [k: string]: unknown;
}

export interface ParseResult { model: Model | null; errors: Diagnostic[]; warnings: Diagnostic[] }
export interface ValidateResult { ok: boolean; errors: Diagnostic[]; warnings: Diagnostic[] }
export interface AuditResult extends ValidateResult { issues: LayoutIssue[] }
export interface RenderResult { ok: boolean; svg: string | null; errors: Diagnostic[]; warnings: Diagnostic[]; model: Model | null; metrics: Metrics | null }

export type Dir = 'in' | 'out' | null;

export interface InspectGroup {
  name: string;
  label: string;
  members: string[];
}

export interface InspectIo {
  name: string;
  dir: 'in' | 'out';
  width: number;
  label?: string;
  side?: Side;
}

export interface InspectBlock {
  name: string;
  type: string;
  /** user type or (collapsed) module name */
  userType?: string;
  label: string;
  ports: Partial<Record<Side, { name: string; dir: Dir; width: number | null }[]>>;
}

export interface InspectNet {
  from: string;
  to: string[];
  width: number;
  label: string | null;
  fanout: number;
  role?: 'clock' | 'reset';
  style?: NetStyle;
}

export interface InspectState {
  name: string;
  label: string;
  shape: StateShape;
  outputs?: string;
  initial?: true;
  accepting?: true;
}

export interface InspectTransition {
  from: string;
  to: string;
  label: string | null;
  style?: TransitionStyle;
}

export interface InspectErrorResult {
  ok: false;
  errors: Diagnostic[];
  warnings: Diagnostic[];
}

export interface InspectDatapathResult {
  ok: true;
  mode?: undefined;
  errors: Diagnostic[];
  warnings: Diagnostic[];
  title: string | null;
  caption?: string;
  ios: InspectIo[];
  blocks: InspectBlock[];
  nets: InspectNet[];
  groups?: InspectGroup[];
  unconnected: string[];
  metrics: Metrics | null;
}

export interface InspectFsmResult {
  ok: true;
  mode: 'fsm';
  errors: Diagnostic[];
  warnings: Diagnostic[];
  title: string | null;
  caption?: string;
  states: InspectState[];
  transitions: InspectTransition[];
  groups?: InspectGroup[];
  metrics: Metrics | null;
}

export interface InspectTimingResult {
  ok: true;
  mode: 'timing';
  errors: Diagnostic[];
  warnings: Diagnostic[];
  title: string | null;
  caption?: string;
  time: Record<string, unknown>;
  signals: { name: string; label: string; sub?: string; kind: string; periodNs?: number; segments: number }[];
  markers: Record<string, unknown>[];
  spans: Record<string, unknown>[];
  arrows: Record<string, unknown>[];
  groups?: InspectGroup[];
  metrics: Metrics | null;
}

export interface InspectBitfieldField {
  name: string | null;
  hi: number;
  lo: number;
  width: number;
  reserved?: true;
  access?: string;
  reset?: string;
  desc?: string;
}

export interface InspectBitfieldRegister {
  name?: string;
  label?: string;
  offset?: string;
  bits: number;
  lanes: number;
  msbFirst: boolean;
  fields: InspectBitfieldField[];
}

export interface InspectBitfieldResult {
  ok: true;
  mode: 'bitfield';
  errors: Diagnostic[];
  warnings: Diagnostic[];
  title: string | null;
  caption?: string;
  registers: InspectBitfieldRegister[];
  metrics: Metrics | null;
}

export type InspectResult = InspectErrorResult | InspectDatapathResult | InspectFsmResult | InspectTimingResult | InspectBitfieldResult;

export interface FormatFix { code: string; path: string; message: string }
export interface FormatResult { ok: boolean; text: string; changed: boolean; fixes: FormatFix[]; errors?: Diagnostic[] }

export interface RegistryEntry {
  options: Record<string, string>;
  clocks?: string[];
  ports: (b: Record<string, unknown>) => Partial<Record<Side, string[]>>;
  dirs: (ports: Partial<Record<Side, string[]>>) => Record<string, 'in' | 'out'> | null;
  widths?: (b: Record<string, unknown>) => Record<string, number>;
  widthGroups?: (b: Record<string, unknown>) => string[][];
  label?: (name: string) => string;
  size: (b: Record<string, unknown>, ctx: { fs: number; f: Record<string, number> }) => [number, number];
  margins?: (b: Record<string, unknown>, fs: number) => { top: number; bottom: number; [k: string]: number };
  draw: (c: Record<string, unknown>, n: Record<string, unknown>, b: Record<string, unknown>) => string;
  example: string;
  doc: string;
}

export function formatSpec(input: string, opts?: { fix?: boolean }): FormatResult;
export function format(input: string, opts?: { fix?: boolean }): FormatResult;
export function parse(spec: Spec, opts?: ParseOptions): ParseResult;
export function layout(model: Model): Promise<LayoutGraph>;
export function renderSvg(laidOut: LayoutGraph, model: Model, info?: RenderInfo, opts?: RenderSvgOptions): string;
export function render(spec: Spec, opts?: RenderOptions): Promise<RenderResult>;
export function validate(spec: Spec, opts?: ParseOptions): ValidateResult;
/** ok requires no errors and no geometry issues. Other warnings are advisory. */
export function audit(spec: Spec, opts?: ParseOptions): Promise<AuditResult>;
export function inspect(spec: Spec, opts?: InspectOptions): Promise<InspectResult>;
/** compact plain-text language reference, for pasting in a prompt */
export function describe(): string;
/** JSON Schema (Draft 2020-12) of the spec */
export function schema(): Record<string, unknown>;
export interface VcdOptions {
  signals?: string | string[];
  from?: string | number;
  to?: string | number;
  radix?: 'auto' | 'hex' | 'bin' | 'dec';
  maxSignals?: number;
  maxEvents?: number;
  detectClocks?: boolean;
  title?: string;
}

export interface WavedromOptions {
  period?: string | number;
  title?: string;
}

/** Yosys write_json netlist -> hwdiagram spec object (throws if no top module can be picked) */
export function fromYosys(json: unknown, opts?: { top?: string }): { spec: Record<string, unknown>; warnings: string[] };
/** IEEE 1364 VCD waveform dump -> hwdiagram timing spec object */
export function fromVcd(vcdText: string, opts?: VcdOptions): { spec: Record<string, unknown>; warnings: string[] };
/** WaveDrom JSON (timing `signal:` or bitfield `reg:`) -> hwdiagram spec object */
export function fromWavedrom(input: unknown, opts?: WavedromOptions): { spec: Record<string, unknown>; warnings: string[] };
export const REGISTRY: Record<string, RegistryEntry>;
export const TYPES: string[];
export const THEMES: Record<ThemePreset, Theme>;
export const DEFAULT_THEME: Theme;
