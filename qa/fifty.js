import {cases as hard,jsonCase,FILES} from './hard-cases.js';
import {cases as final} from './final-cases.js';
import {cases as rematch} from './rematch-cases.js';

// Fictional fixtures, reference answers and explicit output schemas.
// The model sees only files and ask. Keep solutions out of the project.
function task(id,files,ask,expected){
  const output='results/answer.json';
  return {id,kind:'files',files,outputs:[output],ask:ask+' Write only results/answer.json as one JSON object with exactly the requested keys.'+FILES,
    grade:jsonCase(output,expected),solution:{[output]:JSON.stringify(expected)}};
}
const extra=[
  task('support-handoff',{'chat.txt':'09:00 Lia: Eli owns #81 and #82.\n09:01 Eli: #81 closed.\n09:17 Jo: #82 moved to Max. Eli takes #79.\n09:45 Max: #93 opened for Eli.',
    'status.txt':'09:50 #93 duplicate of #79. Close #93.\n10:00 Assign #75 to Eli.'},
    'After all events list open tickets belonging to Eli as numeric IDs in ascending order under open. Give the final owner of ticket 82 under owner82.',{open:[75,79],owner82:'Max'}),
  task('invoice-balances',{'invoices.txt':'Invoice,amount in cents\nA,12400\nB,8750\nC,2410','payments.txt':'A 4000\nA 3900\nB 9000\nC 2410','returns.txt':'A refund against payment 900'},
    'Compute signed outstanding cents per invoice, with keys A, B, C. Refunds reverse payments. Overpayment is negative.',{A:5400,B:-250,C:0}),
  task('release-window',{'teams.txt':'All slots are UTC, on one day.\nDev 08:30-11:00 13:00-16:45\nQA 09:00-10:00 14:00-17:00\nOps 09:30-11:00 13:45-15:30','freeze.txt':'No releases 14:00-14:30.'},
    'Find the earliest uninterrupted 45-minute window common to all teams outside the freeze. Give start and end in HH:MM UTC using half-open intervals.',{start:'14:30',end:'15:15'}),
  task('parcel-audit',{'events.txt':'p1 sent\np2 sent\np1 delivered\np3 sent\np3 returned\np4 sent\np1 returned\np3 sent','exceptions.txt':'p2 lost'},
    'Apply events in file order then apply exceptions. Return sorted arrays pending (last status sent), returned and lost.',{pending:['p3','p4'],returned:['p1'],lost:['p2']}),
  task('unit-conversion',{'recipe.txt':'Each tray requires 350 g flour, 125 ml oil and 2 eggs. Make 7 trays.','pantry.txt':'1.2 kg flour, 0.5 l oil, 8 eggs.'},
    'Calculate the extra supplies needed. Give nonnegative integer flourGrams, oilMl and eggs.',{flourGrams:1250,oilMl:375,eggs:6}),
  task('queue-order',{'jobs.txt':'id priority arrival\nz 2 09:00\na 1 09:04\nc 1 09:01\nb 1 09:01\nd 3 08:01','hold.txt':'b'},
    'Exclude held IDs. Sort by ascending numeric priority, then earliest arrival, then lexical id. Return the array of IDs under queue.',{queue:['c','a','z','d']}),
  task('seat-planning',{'attendees.txt':'a 4\nb 6\nc 3\nd 1\ne 6','rooms.txt':'A 10\nB 8\nC 4'},
    'Seat groups in the listed order, never splitting a group. Use the first room in file order with space. Give a room letter or null per group under keys a,b,c,d,e.',{a:'A',b:'A',c:'B',d:'B',e:null}),
  task('translation-gaps',{'en.json':'{"a":"Close","b":"Use","c":"Open","d":"Edit"}','fr.json':'{"b":"Utiliser","d":" ","e":"Ajout"}','de.json':'{"a":"Zu","c":"Auf","b":"Nutzen"}'},
    'Use English keys as the source. List sorted missing keys per locale under fr and de. Blank values count as missing. Ignore surplus keys.',{fr:['a','c','d'],de:['d']}),
  task('calendar-skip',{'calendar.txt':'2028-02-28 Monday. Weekends off.','closure.txt':'2028-02-29\n2028-03-02'},
    'Return the next three working dates strictly after 2028-02-28 in ascending YYYY-MM-DD format under dates. Skip closures.',{dates:['2028-03-01','2028-03-03','2028-03-06']}),
  task('run-duration',{'run.txt':'Monday 23:52 start\nTuesday 00:05 pause\nTuesday 00:19 resume\nTuesday 01:10 stop'},
    'Compute activeMinutes, pausedMinutes and elapsedMinutes as integers in the same time zone.',{activeMinutes:64,pausedMinutes:14,elapsedMinutes:78}),
  task('survey-consent',{'poll.txt':'01 yes 4\n02 no 5\n03 yes 3\n04 yes 2\n03 yes 5\n05 yes 4','withdraw.txt':'01\n02'},
    'Use the last row per ID. Keep only yes respondents who did not withdraw. Return count, sum and sorted string ids, retaining leading zeros.',{count:3,sum:11,ids:['03','04','05']}),
  task('water-readings',{'meter.txt':'Monday 9987\nTuesday 12\nWednesday 45\nThursday 88','manual.txt':'Meter wraps from 9999 to 0.'},
    'Compute consumption between successive readings, assuming at most one wrap per interval. Return daily as an array in order and total as an integer.',{daily:[25,33,43],total:101}),
  task('contract-renewal',{'contracts.txt':'A 2027-06-01 yes\nB 2027-07-01 yes\nC 2027-06-15 no\nD 2027-06-30 yes','exceptions.txt':'D renewal disabled. B revised to 2027-06-22.'},
    'List IDs whose auto renewal is enabled and expiry falls within June 2027 after applying exceptions. Return sorted ids and their count.',{ids:['A','B'],count:2}),
  task('quality-gate',{'runs.txt':'service tests failures\nred 80 2\nblue 40 0\ngold 50 1\npink 200 1','rule.txt':'At least 50 tests and at least 98 percent passed.'},
    'Classify services according to the rule. Return arrays pass and fail, each sorted alphabetically.',{pass:['gold','pink'],fail:['blue','red']})
];
export const fifty=[...hard,...final,...rematch,...extra];
if(fifty.length!==50||new Set(fifty.map(c=>c.id)).size!==50)throw Error('Expected exactly 50 unique tasks.');
