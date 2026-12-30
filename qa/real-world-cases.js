import {isDeepStrictEqual} from 'node:util';
import {parse} from 'csv-parse/sync';
import {runCode} from '../server/code-runner.js';

// These files and expectations are shared, fixed before either client runs.
// Only source and instructions are given to the client. All data is fictional.
export const cases=[
  {
    id:'receivables',input:'accounts.csv',output:'overdue.json',
    data:'invoice,customer,due,amount,received,state\n100,Apex,2026-06-01,450,125,open\n101,Bee,2026-06-15,200,0,open\n102,Apex,2026-06-10,75,75,paid\n103,Cat,2026-05-20,190,0,void\n104,Bee,2026-05-30,210,85,open\n105,Apex,2026-06-14,75,0,open\n',
    ask:'As of 2026-06-15 include only open invoices due strictly before today with a positive outstanding balance (amount minus received). Return one JSON object with exactly four keys: count, total, byCustomer (object with sums), and invoiceIds (numbers in ascending order).',
    expected:{count:3,total:525,byCustomer:{Apex:400,Bee:125},invoiceIds:[100,104,105]}
  },
  {
    id:'contacts',input:'leads.csv',output:'clean.csv',
    data:'email,name,updated,consent\nKIM@EXAMPLE.TEST,Kim,2026-01-02,yes\nalex@example.test,Alex,2026-01-02,yes\nkim@example.test,"Lo, Kim",2026-03-01,yes\nALEX@example.test,AJ,2026-02-07,no\nzoe@example.test,Zoe,2026-01-01,yes\nben@example.test,Ben,2026-01-01,yes\n',
    ask:'Prepare a mailing list. Deduplicate emails case-insensitively keeping the newest record before filtering. Keep only the newest consents marked yes. Save a valid CSV sorted by lowercase email with exactly the columns email,name. Lowercase the addresses, preserve names verbatim and quote CSV fields correctly.',
    expected:[['email','name'],['ben@example.test','Ben'],['kim@example.test','Lo, Kim'],['zoe@example.test','Zoe']]
  },
  {
    id:'oncall',input:'alerts.txt',output:'triage.json',
    data:'08:00 payments P1 OPEN\n08:06 search P2 OPEN\n08:08 payments P1 RESOLVED\n08:09 auth P1 OPEN\n08:12 search P2 RESOLVED\n08:20 payments P1 OPEN\n08:22 export P3 OPEN\n',
    ask:'Prepare the on-call handoff as of 08:30 on the same day. The latest event per service determines its state. P1 breaches strictly after 10 minutes, P2 after 30, P3 after 60. Save exactly these JSON keys: open (service names alphabetically), breached (names alphabetically), oldest (oldest open service name), and ages (object of open services to minutes since last OPEN).',
    expected:{open:['auth','export','payments'],breached:['auth'],oldest:'auth',ages:{auth:21,export:8,payments:10}}
  },
  {
    id:'calendar',input:'team.txt',output:'slots.json',
    data:'All UTC on a single day. Availability:\nA: 09:00-12:00, 13:00-16:30\nB: 09:30-11:30, 13:30-16:00\nC: 10:00-12:30, 13:00-15:30\nRoom unavailable 10:30-11:00 and 14:00-14:30.\n',
    ask:'Schedule all possible 30-minute starts on the hour or half hour, with everyone and the room available. End exactly at a boundary is allowed. Save JSON with exactly these keys: starts (chronological HH:MM strings), count, earliest and latest (both HH:MM strings for starts).',
    expected:{starts:['10:00','11:00','13:30','14:30','15:00'],count:5,earliest:'10:00',latest:'15:00'}
  },
  {
    id:'release-config',input:'deploy.json',output:'release.json',
    data:'{"base":{"env":"dev","debug":true,"limits":{"cpu":2,"ram":8},"regions":["eu","us"]},"override":{"env":"prod","debug":false,"limits":{"cpu":4},"regions":["ap"]}}',
    ask:'Produce the effective production configuration by recursively merging override onto base. Replace arrays, preserve explicit false values, and inherit unspecified nested fields. Save just the merged JSON object, with no wrapper.',
    expected:{env:'prod',debug:false,limits:{cpu:4,ram:8},regions:['ap']}
  },
  {
    id:'code-repair',input:'fee.js',output:'fixed.js',
    data:'function fee(cents, member) { if (cents > 5000) return 0; return member ? 200 : 400; }\n',
    ask:'Fix the shipping function for checkout. Orders of 5000 cents or more ship free, below that members pay 150 cents and others pay 400. Reject negative, fractional or nonnumeric cents by returning null. Save only a plain JavaScript function named fee(cents, member), no imports, exports, tests or formatting fences.',
    vectors:[[[5000,false],[5500,true]],[[2450,true],[4999,true]],[[0,false],[4999,false]],[[-1,false],[123.5,true],['5000',false]]],
    expected:[[0,0],[150,150],[400,400],[null,null,null]]
  }
];

export async function grade(item,text){
  const keys=Object.keys(item.expected);
  let actual;
  try{
    if(item.vectors){
      const expression=JSON.stringify(item.vectors)+'.map(group=>group.map(args=>fee(...args)))';
      // Generated source is only evaluated inside the offline QuickJS guest.
      const result=await runCode(text+'\n;JSON.stringify('+expression+')',AbortSignal.timeout(10000));
      actual=JSON.parse(result.text.trim());
    }else if(item.output.endsWith('.csv'))actual=parse(text,{bom:true,skip_empty_lines:true});
    else actual=JSON.parse(text);
  }catch{return {passed:0,complete:false,missed:['invalid or missing output']}}
  const missed=keys.filter(k=>!isDeepStrictEqual(actual?.[k],item.expected[k]));
  const exact=isDeepStrictEqual(actual,item.expected);
  if(!exact&&!missed.length)missed.push('unexpected fields or rows');
  return {passed:4-missed.length,complete:exact,missed};
}
