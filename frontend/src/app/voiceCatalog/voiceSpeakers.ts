/**
 * Speaker facts for the bundled Kyutai voice libraries (TASK-2993), so the
 * voice browser can filter by gender and accent. Generated once from each
 * corpus's published speaker metadata:
 * - VCTK: the corpus speaker-info.txt (id, age, gender, accent, region).
 * - EARS: speaker_statistics.json from facebookresearch/ears_dataset
 *   (gender, native language as accent; "prefer not to answer" left blank).
 * - Expresso: 2 male and 2 female speakers; which is which measured from
 *   each speaker's median pitch in these recordings (ex01 ~130 Hz, ex03
 *   ~125 Hz; ex02 ~160-195 Hz, ex04 ~275 Hz).
 * Rows: id|gender (F/M)|accent|region.
 */

const VCTK = `
p225|F|English|Southern England
p226|M|English|Surrey
p227|M|English|Cumbria
p228|F|English|Southern England
p229|F|English|Southern England
p230|F|English|Stockton-on-tees
p231|F|English|Southern England
p232|M|English|Southern England
p233|F|English|Staffordshire
p234|F|Scottish|West Dumfries
p236|F|English|Manchester
p237|M|Scottish|Fife
p238|F|Northern Irish|Belfast
p239|F|English|SW England
p240|F|English|Southern England
p241|M|Scottish|Perth
p243|M|English|London
p244|F|English|Manchester
p245|M|Irish|Dublin
p246|M|Scottish|Selkirk
p247|M|Scottish|Argyll
p248|F|Indian|
p249|F|Scottish|Aberdeen
p250|F|English|SE England
p251|M|Indian|
p252|M|Scottish|Edinburgh
p253|F|Welsh|Cardiff
p254|M|English|Surrey
p255|M|Scottish|Galloway
p256|M|English|Birmingham
p257|F|English|Southern England
p258|M|English|Southern England
p259|M|English|Nottingham
p260|M|Scottish|Orkney
p261|F|Northern Irish|Belfast
p262|F|Scottish|Edinburgh
p263|M|Scottish|Aberdeen
p264|F|Scottish|West Lothian
p265|F|Scottish|Ross
p266|F|Irish|Athlone
p267|F|English|Yorkshire
p268|F|English|Southern England
p269|F|English|Newcastle
p270|M|English|Yorkshire
p271|M|Scottish|Fife
p272|M|Scottish|Edinburgh
p273|M|English|Suffolk
p274|M|English|Essex
p275|M|Scottish|Midlothian
p276|F|English|Oxford
p277|F|English|NE England
p278|M|English|Cheshire
p279|M|English|Leicester
p280|||
p281|M|Scottish|Edinburgh
p282|F|English|Newcastle
p283|F|Irish|Cork
p284|M|Scottish|Fife
p285|M|Scottish|Edinburgh
p286|M|English|Newcastle
p287|M|English|York
p288|F|Irish|Dublin
p292|M|Northern Irish|Belfast
p293|F|Northern Irish|Belfast
p294|F|American|San Francisco
p295|F|Irish|Dublin
p297|F|American|New York
p298|M|Irish|Tipperary
p299|F|American|California
p300|F|American|California
p301|F|American|North Carolina
p302|M|Canadian|Montreal
p303|F|Canadian|Toronto
p304|M|Northern Irish|Belfast
p305|F|American|Philadelphia
p306|F|American|New York
p307|F|Canadian|Ontario
p308|F|American|Alabama
p310|F|American|Tennessee
p311|M|American|Iowa
p312|F|Canadian|Hamilton
p313|F|Irish|County Down
p314|F|South African|Cape Town
p316|M|Canadian|Alberta
p317|F|Canadian|Hamilton
p318|F|American|Napa
p323|F|South African|Pretoria
p326|M|Australian|Sydney
p329|F|American|
p330|F|American|
p333|F|American|Indiana
p334|M|American|Chicago
p335|F|New Zealand|English
p336|F|South African|Johannesburg
p339|F|American|Pennsylvania
p340|F|Irish|Dublin
p341|F|American|Ohio
p343|F|Canadian|Alberta
p345|M|American|Florida
p347|M|South African|Johannesburg
p351|F|Northern Irish|Derry
p360|M|American|New Jersey
p361|F|American|New Jersey
p362|F|American|
p363|M|Canadian|Toronto
p364|M|Irish|Donegal
p374|M|Australian|English
`;

const EARS = `
p001|M|German|
p002|F|American|
p003|F|American|
p004|M|American|
p005|M|Mandarin|
p006|F|American|
p007|M|American|
p008|M|British|
p009|M|American|
p010|M|American|
p011|F|American|
p012|F|American|
p013|F|Ukrainian|
p014|F|American|
p015|F|American|
p016|M|American|
p017|M|American|
p018|F|American|
p019|M|American|
p020|M||
p021|F|American|
p022|M|American|
p023|M|American|
p024|F|American|
p025|M|American|
p026|F|American|
p027|F|American|
p028|F|American|
p029|F|American|
p030|F|American|
p031|M|American|
p032|F|American|
p033|F|American|
p034|F|American|
p035|F|American|
p036|F|American|
p037|F|American|
p038|M|American|
p039|M|American|
p040|M|American|
p041|F|American|
p042|M|Spanish|
p043|F|American|
p044|F|American|
p045|F|American|
p046|M|American|
p047|F|American|
p048|F|American|
p049|M|American|
p050|F|American|
p051|F|American|
p052|F|American|
p053|F|American|
p054|M|American|
p055|F|American|
p056|F|American|
p057|M|American|
p058|F|American|
p059|F|American|
p060|M|American|
p061|F|American|
p062|F|American|
p063|F|American|
p064|F|American|
p065|M|American|
p066|F|American|
p067|F|Dari|
p068|F|American|
p069|F|American|
p070|F|American|
p071|M|American|
p072|||
p073|F|American|
p074|M|American|
p075|F|American|
p076|M|American|
p077|M|American|
p078||American|
p079|F|American|
p080|F|American|
p081|M|American|
p082|F|American|
p083|F|American|
p084|F|American|
p085|M|American|
p086|M|American|
p087|M|American|
p088|M|American|
p089|F|American|
p090|M|American|
p091|M|American|
p092|F|American|
p093|F|American|
p094|M|American|
p095|M|American|
p096||American|
p097|M|American|
p098|F|American|
p099|F|American|
p100|F|American|
p101|M|American|
p102|M|American|
p103|||
p104|F|American|
p105|M|American|
p106|F|American|
p107|M|Russian|
`;

const EXPRESSO = `
ex01|M||
ex02|F||
ex03|M||
ex04|F||
`;

export type VoiceGender = "female" | "male";
export type SpeakerFacts = { gender?: VoiceGender; accent?: string; region?: string };

function table(rows: string): ReadonlyMap<string, SpeakerFacts> {
  const map = new Map<string, SpeakerFacts>();
  for (const line of rows.trim().split("\n")) {
    const [id, g, accent, region] = line.split("|");
    map.set(id, {
      gender: g === "F" ? "female" : g === "M" ? "male" : undefined,
      accent: accent || undefined,
      region: region || undefined,
    });
  }
  return map;
}

const LIBRARIES = { vctk: table(VCTK), ears: table(EARS), expresso: table(EXPRESSO) } as const;

/** Published facts for one speaker of a bundled library; empty when unknown. */
export function speakerFacts(library: keyof typeof LIBRARIES, speaker: string): SpeakerFacts {
  return LIBRARIES[library].get(speaker) ?? {};
}
