// config.js — content, not logic: procedures, roles, questions, hospitals and the privacy notice.
// (Targets are set per student by a supervisor in the app; accounts are made by an administrator in the app.)

export const APP_VERSION = '0.20.42';

// Where the logbook server lives. '' = the same address the app was loaded from
// (when the server also serves the app). If the app is hosted elsewhere, for example
// on GitHub Pages, put the server address here, e.g. 'https://logbook.example.org',
// and set ALLOWED_ORIGIN on the server to the address of the app.
export const API_BASE = '';

// ---- Procedures -----------------------------------------------------------------------------
// The list from CapaCare's logbook (Logbook_softcopy_2021.xlsx, sheet "Lists"), in its four surgical groups,
// plus the ways a baby is born from its obstetric logbook. Each procedure has:
//   group     the surgical group it is listed under in "All operations" (Find another operation) (left out: not an operation)
//   delivery  true: a way of giving birth, shown under "Deliveries" (a caesarean is both)
// Shown in this order. Ids are stored in entries: never rename, reuse or delete one (retire it instead, below).
export const PROCEDURE_GROUPS = [
  { id: 'obgyn', name: 'Gynaecology and obstetrics' },
  { id: 'neuro', name: 'Neurosurgery' },
  { id: 'ortho', name: 'Orthopaedics' },
  { id: 'soft', name: 'Soft tissue' },
];

export const PROCEDURES = [
  // Gynaecology and obstetrics
  { id: 'breech_extraction', name: 'Breech extraction', group: 'obgyn', delivery: true },
  { id: 'cs', name: 'Caesarean section', group: 'obgyn', delivery: true },
  { id: 'destructive_delivery', name: 'Destructive delivery (craniotomy)', group: 'obgyn', delivery: true },
  { id: 'dnc', name: 'Dilatation and curettage', group: 'obgyn' },
  { id: 'hysterectomy', name: 'Hysterectomy', group: 'obgyn' },
  { id: 'induction', name: 'Induction of labour', group: 'obgyn' },
  { id: 'placenta', name: 'Manual removal of placenta', group: 'obgyn' },
  { id: 'mva', name: 'Manual vacuum aspiration', group: 'obgyn' },
  { id: 'myomectomy', name: 'Myomectomy', group: 'obgyn' },
  { id: 'prolapse', name: 'Operation for uterine prolapse', group: 'obgyn' },
  { id: 'cystectomy', name: 'Removal of ovarian cyst', group: 'obgyn' }, // called Cystectomy until 0.18
  { id: 'bladder_repair', name: 'Repair of bladder injury', group: 'obgyn' },
  { id: 'tear_repair', name: 'Repair of cervical, vaginal or perineal tear', group: 'obgyn' },
  { id: 'uterine_rupture', name: 'Repair of ruptured uterus', group: 'obgyn' },
  { id: 'uterine_tear', name: 'Repair of uterine tear', group: 'obgyn' },
  { id: 'vvf', name: 'Repair of vesicovaginal fistula (VVF)', group: 'obgyn' },
  { id: 'ectopic', name: 'Salpingectomy for ectopic pregnancy', group: 'obgyn' },
  { id: 'tubal_ligation', name: 'Tubal ligation', group: 'obgyn' },
  { id: 'uterine_tamponade', name: 'Uterine tamponade for PPH', group: 'obgyn' },
  { id: 'vacuum_delivery', name: 'Vacuum delivery', group: 'obgyn', delivery: true },
  { id: 'other_obgyn', name: 'Other gynaecology or obstetrics', group: 'obgyn' },
  // Neurosurgery
  { id: 'craniotomy', name: 'Craniotomy', group: 'neuro' },
  { id: 'other_neuro', name: 'Other neurosurgery', group: 'neuro' },
  // Orthopaedics
  { id: 'amp_ak', name: 'Amputation above knee', group: 'ortho' },
  { id: 'amp_bk', name: 'Amputation below knee', group: 'ortho' },
  { id: 'amp_foot', name: 'Amputation below ankle', group: 'ortho' },
  { id: 'amp_toe', name: 'Amputation of toe', group: 'ortho' },
  { id: 'amp_hand', name: 'Amputation of hand', group: 'ortho' },
  { id: 'amp_finger', name: 'Amputation of finger', group: 'ortho' },
  { id: 'amp_other', name: 'Amputation, other', group: 'ortho' },
  { id: 'osteomyelitis', name: 'Debridement for osteomyelitis', group: 'ortho' },
  { id: 'septic_joint', name: 'Drainage of septic joint (pyoarthritis)', group: 'ortho' },
  { id: 'ext_fixation', name: 'External fixation', group: 'ortho' },
  { id: 'pop_cast', name: 'Plaster cast (POP) for fracture', group: 'ortho' },
  { id: 'joint_reduction', name: 'Reduction of dislocated joint', group: 'ortho' },
  { id: 'traction_skeletal', name: 'Skeletal traction', group: 'ortho' },
  { id: 'traction_skin', name: 'Skin traction', group: 'ortho' },
  { id: 'other_ortho', name: 'Other orthopaedics', group: 'ortho' },
  // Soft tissue
  { id: 'appendectomy', name: 'Appendicectomy', group: 'soft' }, // British English since 0.19 (the id stays)
  { id: 'chest_tube', name: 'Chest tube', group: 'soft' },
  { id: 'circumcision', name: 'Circumcision (male)', group: 'soft' },
  { id: 'colostomy', name: 'Colostomy', group: 'soft' },
  { id: 'debridement', name: 'Debridement (removing dead tissue)', group: 'soft' }, // called Necrotectomy until 0.18
  { id: 'haematoma', name: 'Evacuation of haematoma', group: 'soft' },
  { id: 'eua', name: 'Examination under anaesthesia', group: 'soft' },
  { id: 'lipoma', name: 'Excision of lipoma', group: 'soft' },
  { id: 'excision_other', name: 'Excision, other', group: 'soft' },
  { id: 'fem_hernia', name: 'Femoral hernia repair', group: 'soft' },
  { id: 'abscess', name: 'Incision and drainage (abscess)', group: 'soft' },
  { id: 'ing_hernia', name: 'Inguinal hernia repair', group: 'soft' },
  // Laparotomy by what was found (since 0.19; the plain 'laparotomy' before it is retired, below)
  { id: 'lap_gastric_perf', name: 'Laparotomy – gastric perforation', group: 'soft' },
  { id: 'lap_typhoid_perf', name: 'Laparotomy – typhoid perforation', group: 'soft' },
  { id: 'lap_stoma_reversal', name: 'Laparotomy – reversal of stoma', group: 'soft' },
  { id: 'strang_hernia', name: 'Laparotomy – strangulated hernia', group: 'soft' }, // called Strangulated hernia repair until 0.18 (the same operation)
  { id: 'lap_other', name: 'Laparotomy – other', group: 'soft' },
  { id: 'large_bowel', name: 'Large bowel resection', group: 'soft' },
  { id: 'orchidectomy', name: 'Orchidectomy', group: 'soft' },
  { id: 'foreign_body', name: 'Removal of foreign body', group: 'soft' },
  { id: 'hydrocele', name: 'Scrotal hydrocele', group: 'soft' },
  { id: 'secondary_closure', name: 'Secondary closure of wound', group: 'soft' },
  { id: 'skin_graft', name: 'Skin graft', group: 'soft' },
  { id: 'small_bowel', name: 'Small bowel resection', group: 'soft' },
  { id: 'suprapubic_puncture', name: 'Suprapubic puncture', group: 'soft' },
  { id: 'us_drainage', name: 'Ultrasound guided percutaneous drainage', group: 'soft' },
  { id: 'umb_hernia', name: 'Umbilical hernia repair', group: 'soft' },
  { id: 'urethral_cath', name: 'Urethral catheterisation', group: 'soft' },
  { id: 'urethral_dilation', name: 'Urethral dilatation for stricture', group: 'soft' },
  { id: 'ventral_hernia', name: 'Ventral hernia repair', group: 'soft' },
  { id: 'dressing', name: 'Wound cleaning and dressing', group: 'soft' },
  { id: 'wound_suturing', name: 'Wound suturing', group: 'soft' },
  { id: 'other_soft', name: 'Other soft tissue', group: 'soft' },
  // Deliveries that are not operations
  { id: 'normal_delivery', name: 'Normal delivery', delivery: true },
  { id: 'forceps_delivery', name: 'Forceps delivery', delivery: true },
];

// No longer offered (from the first, invented list), kept so that old entries still show a name.
export const PROCEDURES_RETIRED = [
  { id: 'bowel_perf', name: 'Repair of bowel perforation' },
  { id: 'suprapubic', name: 'Suprapubic cystostomy' },
  { id: 'fracture', name: 'Fracture reduction and splinting' },
  { id: 'burns', name: 'Burns dressing / escharotomy' },
  { id: 'tracheostomy', name: 'Tracheostomy' },
  { id: 'other', name: 'Other / not listed' },
  { id: 'laparotomy', name: 'Laparotomy' }, // until 0.18; since then a laparotomy is logged by what was found
];

export const ALL_PROCEDURES = [...PROCEDURES, ...PROCEDURES_RETIRED];
export const findProcedure = (id) => ALL_PROCEDURES.find((p) => p.id === id);

// Headings that gather the kinds of one operation (since 0.19, asked for by CapaCare). On the New case tab a heading
// is one row that opens its kinds; in "All operations" the kinds are listed under it, in its surgical group. Each kind
// is still a procedure of its own (targets, counts, spreadsheets). Heading ids start with h_, so they can never be
// taken for a procedure id. Never rename or reuse one.
export const PROCEDURE_HEADINGS = [
  { id: 'h_hernia', name: 'Hernia repair', group: 'soft', ids: ['ing_hernia', 'umb_hernia', 'fem_hernia', 'ventral_hernia'] },  // called Hernia until 0.19.5
  { id: 'h_laparotomy', name: 'Laparotomy', group: 'soft', ids: ['lap_gastric_perf', 'lap_typhoid_perf', 'lap_stoma_reversal', 'strang_hernia', 'lap_other'] },
  { id: 'h_amputation', name: 'Amputation', group: 'ortho', ids: ['amp_ak', 'amp_bk', 'amp_foot', 'amp_toe', 'amp_hand', 'amp_finger', 'amp_other'] },
  // since 0.19.6 (CapaCare's e-mail named it); the debridement for osteomyelitis is under Orthopaedics, so not here
  { id: 'h_wound', name: 'Wound management', group: 'soft', ids: ['dressing', 'wound_suturing', 'debridement', 'secondary_closure', 'skin_graft'] },
];
export const findHeading = (id) => PROCEDURE_HEADINGS.find((x) => x.id === id);
// A list of procedure and heading ids as procedure ids, each heading replaced by its kinds.
export const expandHeadings = (ids) => ids.flatMap((id) => (findHeading(id) ? findHeading(id).ids : [id]));

// The rows on the Log tab (New case), the same for every candidate: under "Operations" CapaCare's list (2026-12),
// procedures and headings; under "Deliveries" every way of giving birth. Every other operation is in "All operations"
// (Find another operation).
export const LOG_OPERATIONS = ['h_hernia', 'appendectomy', 'h_laparotomy', 'h_amputation', 'h_wound', 'hydrocele'];
export const LOG_DELIVERIES = ['normal_delivery', 'cs', 'vacuum_delivery', 'forceps_delivery', 'breech_extraction', 'destructive_delivery'];
// The procedures on the Log tab, each once, in that order (the first ones a supervisor sees when setting targets).
export const PROCEDURES_TOP = [...new Set(expandHeadings([...LOG_OPERATIONS, ...LOG_DELIVERIES]))].map(findProcedure);

// CapaCare's candidate numbers are the year and month the candidate began and a letter: 2015-03D. Those who began in
// the same month are a batch (the administrator's Overview groups them). Returns { id: '2015-03', year, month } or null
// for a number that is not made that way (an older account, a supervisor's own logbook).
export function batchOf(candidate) {
  const m = /^(\d{4})-(0[1-9]|1[0-2])[A-Z]/.exec(String(candidate || ''));
  return m ? { id: `${m[1]}-${m[2]}`, year: Number(m[1]), month: Number(m[2]) } : null;
}

// The four roles CapaCare already uses in its logbook, with its definitions in plain words.
// "Performed" = supervised or independent (counts towards targets).
// Every procedure is logged afterwards, so the words are in the past tense (Observed, not Observing). `label` is
// the short name (the choice when logging, the supervisor's and administrator's lists, the CSV); `done` says it in
// a sentence where the student's own entries are listed (History). The ids are stored and never change.
// `hint` is the line under the choice when logging, always in two short sentences: what I did, then what the
// senior did. `tag` is the small box on the right of the choice: whether I was scrubbed (for a delivery that is
// not an operation: whether I touched the mother), `tagOn` true when I was.
// `doneBy` is `done` as someone else reads it (a supervisor looking at a student's case), where `done` would say
// "my own"; without it `done` is used.
// `birth` is the wording for a delivery that is not an operation (the obstetric logbook's definitions).
export const ROLES = [
  { id: 'observing', label: 'Observed', hint: 'I watched. Others operated.', tag: 'Not scrubbed', tagOn: false, done: 'Observed',
    birth: { hint: 'I watched. Others delivered.', tag: 'Hands off' } },
  { id: 'assisting', label: 'Assisted', hint: 'I helped. A senior surgeon operated.', tag: 'Scrubbed', tagOn: true, done: 'Assisted',
    birth: { hint: 'I helped. A colleague delivered.', tag: 'Hands on' } },
  { id: 'supervised', label: 'Surgeon, supervised', hint: 'I operated. A senior surgeon helped.', tag: 'Scrubbed', tagOn: true, done: 'Operated with supervisor',
    birth: { label: 'Delivered, supervised', hint: 'I delivered. A supervisor was in the room.', tag: 'Hands on', done: 'Delivered with supervisor' } },
  { id: 'independent', label: 'Surgeon, independent', hint: 'I operated. No one more senior was scrubbed.', tag: 'Scrubbed', tagOn: true, done: 'Operated on my own', doneBy: 'Operated alone',
    birth: { label: 'Delivered alone', hint: 'I delivered. No supervisor was in the room.', tag: 'Hands on', done: 'Delivered on my own', doneBy: 'Delivered alone' } },
];

// Targets (how many a student should perform) are set per student by a supervisor in the app, not here: they
// are 'target' events made by the server (see core.targets). These are the procedures a target can be set for,
// in the order the supervisor sees them (those on the New case tab first), and the highest number allowed.
export const TARGET_PROCEDURES = [...PROCEDURES_TOP, ...PROCEDURES.filter((p) => !PROCEDURES_TOP.includes(p))];
export const MAX_TARGET = 500;

// ---- Details and follow-up -----------------------------------------------------------------
// The questions of CapaCare's surgical and obstetric logbooks (Logbook_softcopy_2021.xlsx), as fixed lists and
// whole numbers only. Not taken over: patient initials and address (they identify the patient), times of day
// (the operation time in minutes is asked instead) and dates after the operation (days are asked instead).
// Each field: `label` (in summaries), `ask` (in the form, if different), `help` (the explanation behind a small "?"
// after the question, for a word that may be unclear), `options` [id, words] or `number`
// {min, max} with an optional `unit`, and `showIf` {question: [answers]}: only asked when one of those answers
// is chosen. Field ids and option ids are stored in entries: never rename or reuse one. To stop asking a field,
// take it out of the lists further down and mark it `retired` (true, or a line for the codebook); old entries keep it.

const YES_NO = [['yes', 'Yes'], ['no', 'No']];

// The questions about one baby. Baby 2 and 3 are only asked for twins and triplets.
function babyFields(n) {
  const p = n === 1 ? 'baby_' : `baby${n}_`;
  const who = n === 1 ? 'Baby' : `Baby ${n}`;
  const showIf = n === 1 ? undefined : { babies: n === 2 ? ['2', '3'] : ['3'] };
  return {
    [`${p}outcome`]: { label: who, ask: 'Outcome at birth', options: [['alive', 'Alive'], ['fresh_stillbirth', 'Died during labour'], ['macerated', 'Died before labour']], showIf },
    [`${p}presentation`]: { label: `${who}, position`, ask: 'Position', options: [['cephalic', 'Cephalic'], ['breech', 'Breech'], ['transverse', 'Transverse']], showIf },
    [`${p}sex`]: { label: `${who}, sex`, ask: 'Sex', options: [['male', 'Male'], ['female', 'Female']], showIf },
    [`${p}weight_g`]: { label: `${who}, weight`, ask: 'Weight', unit: 'grams', number: { min: 500, max: 6000 }, showIf },
    // buttons: a row of buttons 0 to 10 instead of a number field (one tap, faster); still stored as a number
    [`${p}apgar1`]: { label: `${who}, Apgar 1 min`, ask: 'Apgar at 1 min', unit: 'of 10', number: { min: 0, max: 10 }, buttons: true, showIf },
    [`${p}apgar5`]: { label: `${who}, Apgar 5 min`, ask: 'Apgar at 5 min', unit: 'of 10', number: { min: 0, max: 10 }, buttons: true, showIf },
  };
}
const babyIds = (n) => Object.keys(babyFields(n));

// The follow-up of baby n (1, 2 or 3): alive or died after the birth, and if it died, after how many days.
function babyFollowUpFields(n) {
  const p = n === 1 ? 'baby_' : `baby${n}_`;
  const who = n === 1 ? 'Baby' : `Baby ${n}`;
  return {
    [`${p}after`]: { label: `${who}, after birth`, ask: 'Outcome', options: [['alive', 'Alive'], ['died', 'Died'], ['unknown', 'Not known']] },
    [`${p}died_day`]: { label: `${who}, died on day`, ask: 'Days from birth until death', unit: 'days', number: { min: 0, max: 365 }, showIf: { [`${p}after`]: ['died'] } },
  };
}

// Asked after the role, before saving. All optional: "Save" works with nothing filled in.
// In this order in summaries and in the CSV file.
export const DETAIL_FIELDS = {
  // the patient, or the mother
  sex: { label: 'Sex', options: [['male', 'Male'], ['female', 'Female']] },
  age_years: { label: 'Age', unit: 'years', number: { min: 0, max: 120 } },
  gravida: { label: 'Gravida', help: 'Pregnancies including this one', number: { min: 1, max: 20 } },
  para: { label: 'Para', help: 'Births before this one', number: { min: 0, max: 20 } },
  children_alive: { label: 'Children alive', number: { min: 0, max: 20 } },
  induction: { label: 'Start of labour', ask: 'How labour started', options: [['spontaneous', 'Spontaneous'], ['oxytocin', 'Oxytocin'], ['foley', 'Foley catheter'], ['rom', 'Rupture of membranes']] },
  // the babies
  babies: { label: 'Babies', ask: 'Number of babies', options: [['1', 'One'], ['2', 'Twins'], ['3', 'Triplets']] },
  ...babyFields(1),
  ...babyFields(2),
  ...babyFields(3),
  // complications at the birth (until 0.13 one question in the follow-up, mat_complication, where only one could be chosen)
  pph: { label: 'Heavy bleeding (postpartum haemorrhage)', options: YES_NO },
  shoulder_dystocia: { label: 'Shoulder dystocia', help: 'The baby\'s shoulder got stuck after the head was born', options: YES_NO },
  // the operation
  side: { label: 'Side', retired: 'No longer asked: until version 0.18 for hernia repairs, hydrocele, orchidectomy, amputations and a chest tube.', options: [['left', 'Left'], ['right', 'Right'], ['both', 'Both']] },
  hernia_technique: { label: 'Hernia repair technique', ask: 'Technique', options: [['bassini', 'Bassini'], ['desarda', 'Desarda'], ['darn', 'Moloney darn'], ['lichtenstein', 'Lichtenstein'], ['shouldice', 'Shouldice'], ['other', 'Other']] },
  mesh: { label: 'Mesh used', options: YES_NO },
  urgency: { label: 'Urgency', options: [['elective', 'Planned'], ['emergency', 'Emergency']] },
  cs_reason: { label: 'Main reason', options: [['abnormal_presentation', 'Abnormal position'], ['prolonged_labour', 'Prolonged labour'], ['cord_prolapse', 'Cord prolapse'], ['uterine_rupture', 'Uterine rupture'], ['preeclampsia', 'Pre-eclampsia'], ['fetal_infection', 'Fetal infection'], ['placenta', 'Placenta problem'], ['previous_cs', 'Previous caesarean'], ['bicornuate', 'Bicornuate uterus'], ['other', 'Other']] },
  anaesthesia: { label: 'Anaesthesia', options: [['none', 'None'], ['local', 'Local'], ['ketamine', 'Ketamine'], ['spinal', 'Spinal or epidural'], ['general', 'General'], ['local_ketamine', 'Local + ketamine'], ['spinal_ketamine', 'Spinal + ketamine'], ['spinal_local', 'Spinal + local'], ['other', 'Other']] },
  duration_min: { label: 'Operation time', help: 'First cut to last stitch', unit: 'minutes', number: { min: 1, max: 1440 } },
  blood_loss_ml: { label: 'Blood loss', unit: 'ml', number: { min: 0, max: 5000 } },
  // Surgical Apgar (Gawande 2007): the option id is the number of points.
  sapgar_blood: { label: 'Surgical Apgar, blood loss', ask: 'Blood loss', options: [['3', '100 ml or less'], ['2', '101–600 ml'], ['1', '601–1000 ml'], ['0', 'More than 1000 ml']] },
  sapgar_map: { label: 'Surgical Apgar, lowest MAP', ask: 'Lowest blood pressure (MAP)', options: [['0', 'Under 40'], ['1', '40–54'], ['2', '55–69'], ['3', '70 or more']] },
  sapgar_hr: { label: 'Surgical Apgar, lowest heart rate', ask: 'Lowest heart rate (BPM)', options: [['4', '55 or less'], ['3', '56–65'], ['2', '66–75'], ['1', '76–85'], ['0', 'More than 85']] },
  // From the first, invented list: no longer asked, kept so old entries still show it.
  cs_indication: { label: 'Main reason', retired: true, options: [['obstructed', 'Obstructed labour'], ['previous_cs', 'Previous caesarean'], ['fetal_distress', 'Fetal distress'], ['malpresentation', 'Breech or other position'], ['bleeding', 'Bleeding'], ['eclampsia', 'Eclampsia'], ['other', 'Other']] },
};

// Added later, from the History tab, as a follow-up on the entry (the entry itself never changes).
// A newer follow-up replaces older answers to the same question.
export const FOLLOWUP_FIELDS = {
  // asked in the follow-up until 0.13; since 0.14 asked when logging the birth (pph and shoulder_dystocia), where both can be answered
  mat_complication: { label: 'Complication at birth', retired: 'No longer asked: until version 0.13 in the follow-up; since 0.14 in the details as pph and shoulder_dystocia.', options: [['none', 'None'], ['pph', 'Heavy bleeding (postpartum haemorrhage)'], ['shoulder_dystocia', 'Shoulder dystocia']] },
  patient: { label: 'Patient', ask: 'Outcome', options: [['alive', 'Alive'], ['died', 'Died'], ['unknown', 'Not known']] },
  mother: { label: 'Mother', ask: 'Outcome', options: [['alive', 'Alive'], ['died', 'Died'], ['unknown', 'Not known']] },
  died_day: { label: 'Died on day', ask: 'Days from operation until death', unit: 'days', number: { min: 0, max: 365 }, showIf: { patient: ['died'], mother: ['died'] } },
  death_cause: { label: 'Cause of death', options: [['hypertensive', 'High blood pressure (eclampsia)'], ['haemorrhage', 'Bleeding'], ['sepsis', 'Sepsis or infection'], ['obstructed_labour', 'Obstructed labour'], ['anaemia', 'Anaemia'], ['hiv', 'HIV/AIDS'], ['embolism', 'Embolism'], ['uterine_rupture', 'Uterine rupture'], ['other_direct', 'Other direct cause'], ['other_indirect', 'Other indirect cause']], showIf: { mother: ['died'] } },
  wound_infection: { label: 'Wound infection', options: YES_NO },
  reoperation: { label: 'Back to theatre', options: YES_NO },
  referral: { label: 'Referred', ask: 'Referred to another hospital', options: YES_NO },
  days_in_hospital: { label: 'Days in hospital', ask: 'Days in hospital after the operation', unit: 'days', number: { min: 0, max: 365 } },
  // From the first, invented list: no longer asked, kept so old entries still show them.
  complication: { label: 'Complication', retired: true, options: [['none', 'None'], ['wound_infection', 'Wound infection'], ['wound_breakdown', 'Wound opened up'], ['bleeding', 'Bleeding'], ['reoperation', 'Back to theatre'], ['other', 'Other']] },
  baby: { label: 'Baby', retired: true, options: [['alive', 'Alive'], ['stillbirth', 'Stillborn'], ['died', 'Died after birth'], ['unknown', 'Not known']] },
  // Each baby born alive: how it went afterwards (a stillbirth is already in the details, "Outcome at birth").
  ...babyFollowUpFields(1),
  ...babyFollowUpFields(2),
  ...babyFollowUpFields(3),
};

// Which questions are asked, in parts with a heading. An operation asks the surgical logbook's questions, a
// delivery the obstetric logbook's. A delivery that is also an operation (caesarean, vacuum, destructive) asks
// both, each question once; there the blood loss in ml also gives the Surgical Apgar's points.
// A part can have a `note`, shown behind a "?" after its heading, and word a question differently with `ask` or `help`
// ({id: words}, null for none).
// The Surgical Apgar is about the operated patient: at a caesarean, the mother (the baby's is the Apgar under Baby).
const SAPGAR_NOTE_MOTHER = 'This is for the mother';
const BABIES = [
  { title: 'Baby', ids: ['babies', ...babyIds(1)] },
  { title: 'Second baby', ids: babyIds(2) },
  { title: 'Third baby', ids: babyIds(3) },
];
const DETAILS_OPERATION = [
  { title: 'Patient', ids: ['sex', 'age_years'] },
  { title: 'Operation', ids: ['urgency', 'anaesthesia', 'duration_min'] },
  { title: 'Surgical Apgar', ids: ['sapgar_blood', 'sapgar_map', 'sapgar_hr'] }, // one patient: nothing to explain
];
const DETAILS_BIRTH = [
  { title: 'Mother', ids: ['age_years', 'gravida', 'para', 'children_alive', 'induction', 'blood_loss_ml'] },
  ...BABIES,
  { title: 'Complications', ids: ['pph', 'shoulder_dystocia'] },
];
const DETAILS_BIRTH_OPERATION = [
  { title: 'Mother', ids: ['age_years', 'gravida', 'para', 'children_alive', 'induction'] },
  ...BABIES,
  { title: 'Complications', ids: ['pph', 'shoulder_dystocia'] },
  { title: 'Operation', ids: ['urgency', 'anaesthesia', 'duration_min'] },
  { title: 'Surgical Apgar', note: SAPGAR_NOTE_MOTHER, ids: ['blood_loss_ml', 'sapgar_map', 'sapgar_hr'] },
];
// A caesarean: its main reason, and no shoulder dystocia (the baby is not born through the birth canal).
const DETAILS_BY_PROCEDURE = {
  cs: DETAILS_BIRTH_OPERATION.map((s) => (s.title === 'Operation' ? { ...s, ids: ['urgency', 'cs_reason', 'anaesthesia', 'duration_min'] }
    : s.title === 'Complications' ? { ...s, ids: ['pph'] } : s)),
};

// Every operation asks the same, also the small ones such as a dressing (CapaCare, 2026-12; from 0.14 to 0.18 these
// asked no operation time and no Surgical Apgar). The side is no longer asked (until 0.18 for hernias, hydrocele,
// orchidectomy, amputations and a chest tube).
// Asked first under Operation for these: the technique of an inguinal hernia repair, and whether a mesh was used.
export const ASK_TECHNIQUE = ['ing_hernia'];
export const ASK_MESH = ['ing_hernia', 'fem_hernia', 'umb_hernia', 'ventral_hernia', 'strang_hernia'];
// The patient's sex is not asked where the procedure says it: every gynaecology and obstetrics procedure (female), and these (male).
export const MALE_ONLY = ['circumcision', 'orchidectomy', 'hydrocele'];
const sexGiven = (procedure) => {
  const p = findProcedure(procedure);
  return !!p && (p.group === 'obgyn' || MALE_ONLY.includes(procedure));
};

// The follow-up questions in parts, named and worded like the details (Patient or Mother, then short labels): each a
// grey card with its heading in the follow-up form and in the case pop-up's Follow-up tab. At a delivery that is not
// an operation the questions count from the birth instead of the operation (ask).
const FOLLOWUP_OPERATION = [
  { title: 'Patient', ids: ['patient', 'died_day'] },
  { title: 'Complications', ids: ['wound_infection', 'reoperation'] },
  { title: 'Hospital stay', ids: ['referral', 'days_in_hospital'] },
];
// A card per baby, named like in the details; followupFieldsFor leaves out the babies that were not born alive.
const FU_BABIES = [1, 2, 3].map((n) => ({
  title: ['Baby', 'Second baby', 'Third baby'][n - 1], baby: n, ids: n === 1 ? ['baby_after', 'baby_died_day'] : [`baby${n}_after`, `baby${n}_died_day`],
}));
// (The complications at the birth itself are asked when logging it: Complications in the details.)
const FOLLOWUP_BIRTH = [
  { title: 'Mother', ids: ['mother', 'died_day', 'death_cause'], ask: { died_day: 'Days from birth until death' } },
  ...FU_BABIES,
  { title: 'Hospital stay', ids: ['referral', 'days_in_hospital'], ask: { days_in_hospital: 'Days in hospital after the birth' } },
];
const FOLLOWUP_BIRTH_OPERATION = [
  { title: 'Mother', ids: ['mother', 'died_day', 'death_cause'] },
  ...FU_BABIES,
  { title: 'Complications', ids: ['wound_infection', 'reoperation'] },
  { title: 'Hospital stay', ids: ['referral', 'days_in_hospital'] },
];

// Hospitals from CapaCare's logbook (Logbook_softcopy_2021.xlsx, "Hospital name"), sorted by name, obvious
// spelling mistakes corrected, and checked by CapaCare in 2026-12 (13 removed; "PCM Hospital" is "PCMH", and
// "Wilberforce Military Hospital" is "34 Military Hospital"; in 0.20.42 "Serabu Eye Clinic" removed and "UMC Rotifunk,
// Moyamba" and "Jojoima CHC, Kailahun" added). The name is stored in every entry: if one is renamed or removed, old
// entries keep the old name (the server takes any name).
export const HOSPITALS = [
  '34 Military Hospital',
  'Aberdeen Women\'s Centre',
  'Abernita Hospital (Ecowas Street)',
  'Anmaqiya Muslim Hospital',
  'Bai Bureh Memorial Community Hospital',
  'Blue Shield Hospital',
  'Bo Government Hospital',
  'Bonthe Government Hospital',
  'Choithram Hospital, Freetown',
  'City Garden Clinic, Makeni',
  'Connaught Hospital, Freetown',
  'Dr. Bells Hospital (Curney Barnes)',
  'Dr. Yillah Hospital',
  'Emergency Hospital, Freetown',
  'Holy Spirit Hospital, Makeni',
  'Jojoima CHC, Kailahun',
  'Kabala Government Hospital',
  'Kailahun Government Hospital',
  'Kamakwie Wesleyan Hospital',
  'Kambia Government Hospital',
  'Kenema Government Hospital',
  'King Harman Road Hospital',
  'Koidu Government Hospital',
  'Lion Heart Medical Centre',
  'Lumley Government Hospital',
  'Lungi Government Hospital, Port Loko',
  'Magbenteh Community Hospital',
  'Magburaka Government Hospital',
  'Makeni Government Hospital',
  'Marie Stopes Maternity Unit',
  'Masanga Hospital',
  'Moyamba Government Hospital',
  'Nixon Memorial Hospital, Segbwema',
  'Panguma Mission Hospital',
  'PCMH, Freetown',
  'Port Loko Government Hospital',
  'Pujehun Government Hospital',
  'Rijanic Day Care and Surgical Unit',
  'Rokopur Hospital',
  'Rokupa Government Hospital',
  'Serabu Catholic Hospital',
  'St. John of God Catholic Hospital, Lunsar',
  'UMC Kissy',
  'UMC Matru Hospital',
  'UMC Rotifunk, Moyamba',
  'Waterloo Adventist Hospital',
  'Waterloo CHC',
  'Waterloo Street Clinic (T. B. Kamara)',
  'Other',
];

// The privacy notice ("Your data"), shown at the first login and under More, "Advanced", in all three apps.
// Final since 0.17.14 (until then the app marked it as a draft). It is what people were told: agree a change with
// CapaCare first.
export const PRIVACY = {
  contact: 'your CapaCare coordinator',
  keptFor: 'While you are in the training programme. After that, for as long as CapaCare needs it for the programme.',
  // Each part: a heading and one or more short lines in plain words. A line only for one role is
  // { for: 'student' | 'supervisor' | 'admin', text }; the others see it nowhere.
  parts: [
    ['What is stored', [
      'Your candidate number and name.',
      'Your password, scrambled so that nobody can read it, not even CapaCare.',
      { for: 'student', text: 'Each case you log: the procedure, your role, the date, the hospital and your answers to the questions.' },
      { for: 'student', text: 'What happened to the patient afterwards (the follow-up), when you add it.' },
      { for: 'student', text: 'Which supervisors added you, what they signed and the targets they set for you.' },
      { for: 'supervisor', text: 'Which candidates you added, which cases you signed and the targets you set.' },
      { for: 'admin', text: 'What you change on accounts and which files you download (the list of recent changes).' },
    ]],
    ['Why', [
      { for: 'student', text: 'So you can keep your logbook, your supervisor can sign it, and CapaCare can follow the training programme.' },
      { for: 'supervisor', text: 'So candidates can keep their logbook, you can sign it, and CapaCare can follow the training programme.' },
      { for: 'admin', text: 'So candidates can keep their logbook, supervisors can sign it, and CapaCare can follow the training programme.' },
      'Your data is only used for research if an ethics committee has approved it and you have agreed.',
    ]],
    ['Who can see it', [
      'You.',
      { for: 'student', text: 'The supervisors who added you.' },
      { for: 'supervisor', text: 'Your candidates see your name next to your signatures and targets.' },
      'CapaCare administrators.',
    ]],
    ['Where it is kept', [
      { for: 'student', text: 'On your own device, and on a server in Stockholm, Sweden, run by the company Fly.io.' },
      { for: 'supervisor', text: 'On a server in Stockholm, Sweden, run by the company Fly.io. Nothing is kept on your device except that you are logged in.' },
      { for: 'admin', text: 'On a server in Stockholm, Sweden, run by the company Fly.io. Nothing is kept on your device except that you are logged in, and the files you download.' },
    ]],
  ],
};

export const procName = (id) => (findProcedure(id) || { name: id }).name;
// The roles as worded for this procedure: a delivery that is not an operation uses the `birth` wording.
export function rolesFor(procedure) {
  const p = findProcedure(procedure);
  return p && p.delivery && !p.group ? ROLES.map((r) => ({ ...r, ...r.birth })) : ROLES;
}
export const roleLabel = (id, procedure) => (rolesFor(procedure).find((r) => r.id === id) || { label: id }).label;
export const roleDone = (id, procedure) => (rolesFor(procedure).find((r) => r.id === id) || { done: id }).done;
// The same for a supervisor: "Operated alone", not "Operated on my own".
export const roleDoneBy = (id, procedure) => {
  const r = rolesFor(procedure).find((x) => x.id === id);
  return r ? r.doneBy || r.done : id;
};
// The questions for a procedure, as parts: [{ title, ids }]. An unknown procedure is treated as an operation.
// The two `kind`s: is it a delivery, is it an operation (a caesarean is both).
function kind(procedure) {
  const p = findProcedure(procedure);
  return { birth: !!(p && p.delivery), operation: !p || !!p.group };
}
export function detailFieldsFor(procedure) {
  const k = kind(procedure);
  const parts = DETAILS_BY_PROCEDURE[procedure]
    || (k.birth ? (k.operation ? DETAILS_BIRTH_OPERATION : DETAILS_BIRTH) : DETAILS_OPERATION);
  // the technique and the mesh first under Operation; no sex where the procedure says it
  const extra = [ASK_TECHNIQUE.includes(procedure) ? 'hernia_technique' : null, ASK_MESH.includes(procedure) ? 'mesh' : null].filter(Boolean);
  const noSex = sexGiven(procedure);
  return parts
    .map((p) => ({
      ...p,
      ids: [...(p.title === 'Operation' ? extra : []), ...p.ids.filter((id) => !(noSex && id === 'sex'))],
    }))
    .filter((p) => p.ids.length);
}
// details: what was logged with the case. A baby's card is only there for a baby that was born (by the number of
// babies; one when not answered) and not stillborn ("Outcome at birth"; asked when that was not answered).
export function followupFieldsFor(procedure, details = {}) {
  const k = kind(procedure);
  const parts = k.birth ? (k.operation ? FOLLOWUP_BIRTH_OPERATION : FOLLOWUP_BIRTH) : FOLLOWUP_OPERATION;
  const d = details || {};
  const babies = Number(d.babies) || 1;
  const bornAlive = (n) => {
    const outcome = d[n === 1 ? 'baby_outcome' : `baby${n}_outcome`];
    return outcome == null || outcome === 'alive';
  };
  return parts.filter((p) => !p.baby || (p.baby <= babies && bornAlive(p.baby)));
}
// The answers without those to a question that would not be asked now (showIf): after "Died" was changed to "Alive"
// in a later follow-up, the days until death of the first one no longer count. Hidden answers are never saved, but
// the follow-ups of a case are merged, so an older answer can stay behind.
export function shownAnswers(fields, answers) {
  const out = { ...(answers || {}) };
  for (let changed = true; changed;) {
    changed = false;
    for (const id of Object.keys(out)) {
      const c = fields[id] && fields[id].showIf;
      if (c && !Object.entries(c).some(([q, ok]) => ok.includes(out[q]))) { delete out[id]; changed = true; }
    }
  }
  return out;
}
// The log of a case's follow-ups: what each one changed, oldest first. A follow-up can be added at any time and only
// holds the answers that changed, but one that changes nothing (the same answers again, for example from a second
// tablet) is left out, so "Last updated" only moves when something really changed. Each item: { id, ts, on (the day
// it was known), first (the first one that changed anything), changes: [{ id, from, to }] } (from: the answer shown
// before it, undefined when there was none). Used on the tablet (the case pop-up) and on the server (the spreadsheet).
export function followUpLog(followups) {
  const merged = {};
  const out = [];
  for (const f of followups || []) {
    const before = shownAnswers(FOLLOWUP_FIELDS, merged);
    const answers = f.answers || {};
    Object.assign(merged, answers);
    const changes = Object.keys(answers).filter((id) => before[id] !== answers[id]).map((id) => ({ id, from: before[id], to: answers[id] }));
    if (changes.length) out.push({ id: f.id, ts: f.ts, on: f.known_on, first: !out.length, changes });
  }
  return out;
}
// Surgical Apgar (0–10) from an entry's details, or null when a part is missing. The blood loss can also come
// from the blood loss in ml (asked instead at a delivery that is an operation).
export function surgicalApgar(details) {
  const d = details || {};
  let blood = d.sapgar_blood != null ? Number(d.sapgar_blood) : null;
  if (blood == null && d.blood_loss_ml != null) blood = d.blood_loss_ml <= 100 ? 3 : d.blood_loss_ml <= 600 ? 2 : d.blood_loss_ml <= 1000 ? 1 : 0;
  if (blood == null || d.sapgar_map == null || d.sapgar_hr == null) return null;
  return blood + Number(d.sapgar_map) + Number(d.sapgar_hr);
}
// The words shown for a stored answer, e.g. ('anaesthesia', 'spinal') -> 'Spinal or epidural', ('duration_min', 45) -> '45 minutes'.
export function answerLabel(fields, id, value) {
  const f = fields[id];
  if (!f) return String(value);
  if (f.number) return f.unit ? `${value} ${f.unit}` : String(value);
  const o = f.options.find(([v]) => v === value);
  return o ? o[1] : String(value);
}
