// Starter templates for `hwdiagram init`.

export const TEMPLATES = {
  datapath: {
    description: 'Clocked accumulator datapath with inferred bus widths',
    defaultFile: 'diagram.yaml',
    content: `title: Accumulator Datapath
clock: clk
inputs:
  x: 16
  clear: 1
  en: 1
outputs:
  sum: 16
blocks:
  zero: {type: const, label: "0"}
  add: {type: add}
  mux: {type: mux}
  acc: {type: reg, label: acc, en: true, init: 0}
nets:
  - x -> add.a
  - acc.q -> add.b, sum
  - add.y -> mux.in0
  - zero.y -> mux.in1
  - clear -> mux.sel
  - mux.y -> acc.d
  - en -> acc.en
`,
  },

  pipeline: {
    description: '2-stage clocked pipeline with split/concat and groups',
    defaultFile: 'pipeline.yaml',
    content: `title: 2-Stage Pipeline
clock: clk
inputs:
  data_in: 16
outputs:
  data_out: 16
blocks:
  sp: {type: split, parts: {hi: 8, lo: 8}}
  r_hi: {type: reg, label: hi_reg}
  r_lo: {type: reg, label: lo_reg}
  inv: {type: not}
  cat: {type: concat, parts: {hi: 8, lo: 8}}
  r_out: {type: reg, label: out_reg}
groups:
  stage1: {label: "Stage 1", members: [sp, r_hi, r_lo]}
  stage2: {label: "Stage 2", members: [inv, cat, r_out]}
nets:
  - data_in -> sp.a
  - sp.hi -> r_hi.d
  - sp.lo -> r_lo.d
  - r_hi.q -> inv.a
  - inv.y -> cat.hi
  - r_lo.q -> cat.lo
  - cat.y -> r_out.d
  - r_out.q -> data_out
`,
  },

  fsm: {
    description: '3-state hardware FSM with outputs, self-loop, and dashed reset',
    defaultFile: 'fsm.yaml',
    content: `title: Controller FSM
states:
  IDLE: {initial: true, outputs: "ready=1"}
  BUSY: {outputs: "busy=1"}
  DONE: {accepting: true, outputs: "valid=1"}
transitions:
  - IDLE -> BUSY : start
  - BUSY -> BUSY : wait
  - BUSY -> DONE : done
  - DONE -> IDLE : ack
  - BUSY -> IDLE : rst {dashed}
`,
  },

  system: {
    description: 'Generic service architecture with custom types, groups, and net styles',
    defaultFile: 'system.yaml',
    content: `title: Service Architecture
types:
  service: {extends: box, shape: rounded}
  db: {extends: box, shape: cylinder}
  queue: {extends: box, shape: hexagon}
inputs:
  req: 1
outputs:
  resp: 1
blocks:
  api: {type: service, label: "API\\nGateway", ports: {W: [in:1], E: [job:1, out:1], S: [db:1]}}
  q: {type: queue, label: "Job Queue", ports: {W: [enq:1], E: [deq:1]}}
  worker: {type: service, label: Worker, ports: {W: [in:1], E: [store:1]}}
  pg: {type: db, label: Postgres, ports: {N: [q:1], W: [w:1]}}
groups:
  backend: {label: Backend, members: [q, worker, pg]}
nets:
  - req -> api.in
  - api.out -> resp
  - api.job -> q.enq : 1 enqueue {dashed}
  - q.deq -> worker.in : 1 dequeue
  - api.db -> pg.q : 1 query {bidir}
  - worker.store -> pg.w : 1 write
`,
  },

  timing: {
    description: 'Multi-rate timing diagram with clocks, shaded unknown intervals, bus, and markers',
    defaultFile: 'timing.yaml',
    content: `title: SPI Transfer
time:
  unit: ns
  duration: 500ns
  grid: sclk
  bands: true
  ticks: true
signals:
  sclk: {freq: 10MHz}
  cs_n:
    init: 1
    at: ["sclk.fall[0]: 0", "sclk.fall[4]: 1"]
  mosi:
    init: z
    at:
      - {at: "sclk.fall[0]", bus: "0xA5"}
      - {at: "sclk.fall[2]", bus: "0x3C"}
      - "sclk.fall[4]: z"
markers:
  - {at: "sclk.rise[1]", label: SAMPLE, pos: top}
`,
  },

  bitfield: {
    description: 'Hardware register / CSR bitfield layout with bit ranges, access modes, and reset values',
    defaultFile: 'bitfield.yaml',
    content: `title: Control & Status Register (CSR)
bits: 32
legend: true
fields:
  - {bits: "31:24", name: VERSION, access: RO, reset: "0x01", type: op, desc: "Hardware IP revision"}
  - {bits: "15:8", name: CLKDIV, access: RW, reset: "0x04", type: box, desc: "Clock prescaler divisor"}
  - {bits: "3", name: IRQ_EN, access: RW, reset: 0, type: reg, desc: "Interrupt enable"}
  - {bits: "2", name: BUSY, access: RO, reset: 0, type: op, desc: "Transaction in progress"}
  - {bits: "1", name: /RESET, access: RW, reset: 1, type: reg, desc: "Active-low soft reset"}
  - {bits: "0", name: EN, access: RW, reset: 0, type: reg, desc: "Peripheral enable"}
`,
  },

  config: {
    description: 'Starter hwdiagram.config.yaml with theme and reusable custom types',
    defaultFile: 'hwdiagram.config.yaml',
    content: `theme: light
types:
  queue:
    extends: box
    shape: cylinder
    label: QUEUE
    ports: {W: [din], E: [dout]}
  service:
    extends: box
    shape: rounded
    ports: {W: [in], E: [out]}
`,
  },
};

export const TEMPLATE_NAMES = Object.keys(TEMPLATES);
