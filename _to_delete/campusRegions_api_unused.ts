// Contribution Region (2027-01-02, per request: "the region of the state the campus is in -- Telugu states -> Telugu, Tamil Nadu -> Tamil,
// Karnataka -> Kannada, ..."). FCC holds no state per campus, so the state is read from the campus NAME (city / university), then the state's
// language. Confirm or correct with _tmp_campus_states.ts; add a campus to CAMPUS_STATE_EXACT when its name gives no hint.
// Assumed (2027-01-02, not yet confirmed by the requester): Maharashtra -> Marathi, Kerala -> Malayalam, every other state -> Hindi;
// instructors not deployed (Training Institute / no campus) -> "Training".
export const CAMPUS_STATE_EXACT: Record<string, string> = {};

const STATE_HINTS: [RegExp, string][] = [
  [/hyderabad|telangana|chevella|aurora|malla ?reddy|cmr|mvr|kkh|kandlakoya|warangal|secunderabad|medchal|ramky|kfin/i, "Telangana"],
  [/andhra|vizag|visakha|vijayawada|guntur|tirupati|annamacharya|gmrit|rajam|nri|kakinada|srikakulam|nellore|vignan|chalapathi|chalapathy|city\b/i, "Andhra Pradesh"],
  [/chennai|coimbatore|tamil|crescent|amet|sns\b|madurai|trichy|vellore|salem|sathyabama|kalasalingam|joy\b/i, "Tamil Nadu"],
  [/bangalore|bengaluru|banglore|karnataka|mangalore|mysore|yenepoya|yenapoya|spiher|reva|jain|dayananda|manipal/i, "Karnataka"],
  [/pune|mumbai|maharashtra|nagpur|nashik|d ?y ?patil|adypu|symbiosis/i, "Maharashtra"],
  [/kerala|kochi|cochin|trivandrum|thiruvananthapuram|calicut|kozhikode/i, "Kerala"],
  [/delhi|noida|gurgaon|gurugram|haryana|sushant|sharda|galgotias|bennett/i, "Delhi NCR / Haryana"],
  [/lucknow|kanpur|uttar pradesh|varanasi|prayagraj|mathura|gla\b|sanskriti/i, "Uttar Pradesh"],
  [/jaipur|rajasthan|udaipur|jodhpur|vgu|vivekananda global/i, "Rajasthan"],
  [/bhubaneswar|odisha|orissa|cuttack|sri sri/i, "Odisha"],
  [/kolkata|west bengal/i, "West Bengal"], [/ahmedabad|gujarat|surat|vadodara/i, "Gujarat"], [/bhopal|indore|madhya pradesh/i, "Madhya Pradesh"],
];
const STATE_LANGUAGE: Record<string, string> = { Telangana: "Telugu", "Andhra Pradesh": "Telugu", "Tamil Nadu": "Tamil", Karnataka: "Kannada", Maharashtra: "Marathi", Kerala: "Malayalam" };

export function stateOfCampus(campus: string): string | null {
  return CAMPUS_STATE_EXACT[campus] ?? STATE_HINTS.find(([rx]) => rx.test(campus))?.[1] ?? null;
}
/** Region for a person's campuses: the first deployed campus with a known state; "Training" when not deployed; "" when unknown. */
export function contributionRegion(campuses: string[]): string {
  const real = campuses.filter((c) => c && !/training institute/i.test(c));
  if (!real.length) return "Training";
  for (const c of real) { const st = stateOfCampus(c); if (st) return STATE_LANGUAGE[st] ?? "Hindi"; }
  return "";
}
