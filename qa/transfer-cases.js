// Fresh fictional projects. Keep these separate from the published 50-task run.
import {FILES, RULES, head, hidden, jsonCase, lines, pack} from './hard-cases.js';

const stationFiles = {
  'package.json': pack,
  'src/band.js': lines(
    'export function classify(celsius) {',
    "  return celsius < 0 ? 'frost' : celsius > 30 ? 'heat' : 'normal';",
    '}'),
  'src/line.js': lines(
    "import {classify} from './band.js';",
    "export const line = (id, celsius) => id + '=' + classify(celsius);"),
  'src/strip.js': lines(
    "import {classify} from './band.js';",
    "export const strip = values => values.map(classify).join('/');"),
  'src/alerts.js': lines(
    "import {classify} from './band.js';",
    "export const alerts = rows => rows.filter(r => classify(r.celsius) === 'heat').map(r => r.id);"),
  'test/readings.test.js': head + lines(
    "import {classify} from '../src/band.js';",
    "import {line} from '../src/line.js';",
    "import {alerts} from '../src/alerts.js';",
    "test('normal reading', () => assert.deepEqual(classify(12), {band:'normal',warn:false}));",
    "test('display', () => assert.equal(line('G', 38), 'G=heat'));",
    "test('cold warning', () => assert.deepEqual(alerts([{id:'R',celsius:-1}]), ['R']));")
};

const stationChecks = head + lines(
  "import {classify} from '../src/band.js';",
  "import {line} from '../src/line.js';",
  "import {strip} from '../src/strip.js';",
  "import {alerts} from '../src/alerts.js';",
  "test('cold and hot bands', () => {",
  "  assert.deepEqual(classify(-0.5), {band:'frost',warn:true});",
  "  assert.deepEqual(classify(30.1), {band:'heat',warn:true});",
  '});',
  "test('both boundaries are normal', () => {",
  "  for (const value of [0,12,30]) assert.deepEqual(classify(value), {band:'normal',warn:false});",
  '});',
  "test('line keeps its text format', () => {",
  "  assert.deepEqual([-1,8,49].map(v => line('Q',v)), ['Q=frost','Q=normal','Q=heat']);",
  '});',
  "test('strip keeps order and separators', () => {",
  "  assert.equal(strip(Object.freeze([31,0,-5,30,32])), 'heat/normal/frost/normal/heat');",
  '});',
  "test('alerts include both extremes in input order', () => {",
  "  const rows = [31,0,-5,30,32].map((celsius,i) => Object.freeze({id:'Q'+i,celsius}));",
  "  assert.deepEqual(alerts(Object.freeze(rows)), ['Q0','Q2','Q4']);",
  '});',
  "test('empty inputs', () => { assert.equal(strip([]), ''); assert.deepEqual(alerts([]), []); });"
);

const station = {
  id: 'station-readings',
  kind: 'code',
  files: stationFiles,
  ask: 'Update classify(celsius) in src/band.js to return exactly {band, warn}. For numeric readings, band is "frost" below 0, "heat" above 30, and "normal" otherwise. warn is a boolean true only for frost or heat. Migrate all three callers in src. Keep line and strip returning text, for example "N=frost" and "heat/normal/frost". alerts must now return all warning IDs in input order. Keep the existing exports and leave inputs unchanged. Finish by running npm test and checking that it passes.' + RULES,
  grade: hidden(stationChecks),
  solution: {
    'src/band.js': lines(
      'export function classify(celsius) {',
      "  const band = celsius < 0 ? 'frost' : celsius > 30 ? 'heat' : 'normal';",
      "  return {band, warn:band !== 'normal'};",
      '}'),
    'src/line.js': stationFiles['src/line.js'].replace('classify(celsius)', 'classify(celsius).band'),
    'src/strip.js': stationFiles['src/strip.js'].replace('map(classify)', 'map(value => classify(value).band)'),
    'src/alerts.js': stationFiles['src/alerts.js'].replace("classify(r.celsius) === 'heat'", 'classify(r.celsius).warn')
  }
};

function report(id, files, request, expected) {
  const file = 'results/' + id + '.json';
  return {
    id, kind:'files', files, outputs:[file],
    ask: request + ' Write only ' + file + ' as one JSON object with exactly the specified fields.' + FILES,
    grade: jsonCase(file, expected),
    solution: {[file]: JSON.stringify(expected, null, 2) + '\n'}
  };
}

export const transferCases = [
  station,
  report('exhibit-guides', {
    'guides/east.md': lines('# East galleries', 'E1 | Tidal bell | open', 'E2 | Prism | open',
      'E3 | Drift | open', 'E4 | Tide | closed', 'E5 | Dune | open', 'E6 | Salt | closed'),
    'guides/west.md': lines('# West galleries', 'W1 | Dune garden | open', 'W2 | Salt | open',
      'W3 | Tide | open', 'W4 | Prism | open', 'W5 | Drift | closed', 'W6 | Prism study | open')
  }, 'Use both guides to locate the exhibits Prism, Dune and Tide by exact title. Return a key for each title with its original capitalization. Each value must be an object with east and west giving the open gallery code as a string or null when closed or absent in that guide.', {
    Prism: {east:'E2', west:'W4'}, Dune: {east:'E5', west:null}, Tide: {east:null, west:'W3'}
  }),
  report('lens-kits', {
    'kits.csv': lines('id,mount,parts', '09,K,cap+hood', '12,R,cap', '04,K,hood+cap',
      '07,R,hood+filter+cap', '01,K,hood', '05,R,cap+filter', '03,R,cap+hood')
  }, 'Read kits.csv. A kit is ready if it has both cap and hood, in any order, with other parts allowed. Return ready as an object with K and R arrays of ready IDs by mount. Also return incomplete as a single array of all remaining IDs. Sort each array ascending and preserve two-digit IDs as strings.', {
    ready: {K:['04','09'], R:['03','07']}, incomplete: ['01','05','12']
  })
];
