// One-off, READ-ONLY (2027-01-02, per request: "Contribution Region = the language region of the state each campus is in -- Telugu states ->
// Telugu, Tamil Nadu -> Tamil, ..."). FCC itself holds no state per campus, so this:
//   1. looks in BigQuery (FCC's dataset) for any table that has both an institute column and a state / city column;
//   2. lists every TeachOS campus FCC knows (with how many people are on it) and a SUGGESTED state from the city / university in its name,
//      to confirm once -- nothing is saved.
//   pnpm exec tsx src/lib/connectors/_tmp_campus_states.ts
import { BigQuery } from "@google-cloud/bigquery";
import { db, instructorsTable } from "@workspace/db";
import { config } from "./config";

const STATE_HINTS: [RegExp, string][] = [
  [/hyderabad|telangana|chevella|aurora|malla ?reddy|cmr|mvr|kkh|kandlakoya|warangal|secunderabad|medchal|ramky|kfin/i, "Telangana"],
  [/andhra|vizag|visakha|vijayawada|guntur|tirupati|annamacharya|gmrit|rajam|nri|kakinada|srikakulam|nellore|vignan|chalapathi|chalapathy|city\b/i, "Andhra Pradesh"],
  [/chennai|coimbatore|tamil|crescent|amet|sns\b|madurai|trichy|vellore|salem|sathyabama|kalasalingam|joy\b/i, "Tamil Nadu"],
  [/bangalore|bengaluru|banglore|karnataka|mangalore|mysore|yenepoya|yenapoya|spiher|reva|jain|dayananda|manipal/i, "Karnataka"],
  [/pune|mumbai|maharashtra|nagpur|nashik|d ?y ?patil|adypu|symbiosis/i, "Maharashtra"],
  [/kerala|kochi|cochin|trivandrum|thiruvananthapuram|calicut|kozhikode/i, "Kerala"],
  [/delhi|noida|gurgaon|gurugram|haryana|sushant|sharda|galgotias|bennett/i, "Delhi NCR / Haryana / UP"],
  [/lucknow|kanpur|uttar pradesh|varanasi|prayagraj|mathura|gla\b|sanskriti/i, "Uttar Pradesh"],
  [/jaipur|rajasthan|udaipur|jodhpur|vgu|vivekananda global/i, "Rajasthan"],
  [/bhubaneswar|odisha|orissa|cuttack|sri sri/i, "Odisha"],
  [/kolkata|west bengal/i, "West Bengal"], [/ahmedabad|gujarat|surat|vadodara/i, "Gujarat"], [/bhopal|indore|madhya pradesh/i, "Madhya Pradesh"],
];

async function main() {
  const P = config.BIGQUERY_PROJECT_ID!, DS = config.BIGQUERY_DATASET!;
  const bq = new BigQuery({ projectId: P, ...(config.BIGQUERY_CREDENTIALS_JSON ? { credentials: JSON.parse(config.BIGQUERY_CREDENTIALS_JSON) } : {}) });
  try {
    const [cols] = await bq.query({ query: `SELECT table_name, STRING_AGG(column_name, ', ') AS cols FROM \`${P}.${DS}.INFORMATION_SCHEMA.COLUMNS\`
      WHERE REGEXP_CONTAINS(LOWER(column_name), r'state|city|district|region|location|address') GROUP BY table_name
      HAVING table_name IN (SELECT table_name FROM \`${P}.${DS}.INFORMATION_SCHEMA.COLUMNS\` WHERE REGEXP_CONTAINS(LOWER(column_name), r'institute|university|campus'))` });
    console.log("1. BigQuery tables with an institute column AND a state / city / location column:");
    for (const r of cols as { table_name: string; cols: string }[]) console.log(`   ${r.table_name}: ${r.cols}`);
    if (!(cols as unknown[]).length) console.log("   (none)");
  } catch (e) { console.log(`1. BigQuery check failed: ${(e as Error).message.slice(0, 160)}`); }
  const people = (await db.select({ inst: instructorsTable.institutes, inTeachos: instructorsTable.inTeachos }).from(instructorsTable)).filter((p) => p.inTeachos);
  const count = new Map<string, number>();
  for (const p of people) for (const c of p.inst ?? []) if (c) count.set(c, (count.get(c) ?? 0) + 1);
  console.log(`\n2. TeachOS campuses in FCC (${count.size}) -- people on it -- SUGGESTED state (confirm):`);
  for (const [c, n] of [...count].sort((a, b) => b[1] - a[1])) {
    const hint = /training institute/i.test(c) ? "(Training Institute -- not deployed)" : STATE_HINTS.find(([rx]) => rx.test(c))?.[1] ?? "?? please tell me";
    console.log(`   ${c} | ${n} | ${hint}`);
  }
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
