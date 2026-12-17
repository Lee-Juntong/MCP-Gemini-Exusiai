const strategies = ['auto', 'implement', 'precise', 'reason', 'verify', 'explore', 'execute', 'economy'];

export const controls = {
  trace: { type: 'boolean', description: 'Include verified UI route for diagnostics.' },
  strategy: { type: 'string', enum: strategies, default: 'auto',
    description: 'Auto by workload. implement for coding, precise for specs, reason for hard derivations, verify for proof audits, economy for routine work. explore/execute request saved Task for parallel/remote work.' },
  account: { type: 'string', enum: ['auto', 'primary', 'secondary'], description: 'Override account only on user request.' },
  model: { type: 'string', enum: ['auto', 'neon', 'carbon', 'hydrogen'], description: 'Override model. Carbon falls back to Neon on the same profile.' },
  mode: { type: 'string', enum: ['auto', 'chat', 'task'], description: 'Chat defaults to Temporary. Task uses a saved conversation with a guarded deletion request. Ask for subagents explicitly in one Task prompt.' },
  effort: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], description: 'Override Chat effort except on Hydrogen.' },
};

// Classify the host instruction before workspace files are assembled.
function infer(prompt, allowTask) {
  if (/\b(?:verify|check|audit|validate|review)\b.{0,45}\b(?:proof|lemma|derivation|theorem)\b/i.test(prompt)) return 'verify';
  if (allowTask) {
    if (/\b(?:remote (?:computer|browser|execution)|background execution)\b/i.test(prompt)) return 'execute';
    if (/\b(?:subagents?|parallel (?:reviews?|research|investigations?)|independent (?:approaches|reviews|strategies)|proof (?:discovery|strategies|search)|find (?:a )?counterexamples?|literature review)\b/i.test(prompt)) return 'explore';
  }
  if (/\b(?:prove|theorem|lemma|mathematical proof|derive (?:an? |the )?(?:algorithm|bound|equation)|algorithm design|rigorous reasoning)\b/i.test(prompt)) return 'reason';
  if (/\b(?:exact spec(?:ification)?|detailed spec(?:ification)?|acceptance criteria|reproducible (?:bug|failure)|failing (?:unit )?tests?|strict schema)\b/i.test(prompt)) return 'precise';
  if (/\b(?:bulk rename|mechanical edits?|repetitive transformations?|format only)\b/i.test(prompt)) return 'economy';
  return 'implement';
}

export function route({ model = 'auto', account = 'auto', mode = 'auto', effort = 'auto', strategy = 'auto', prompt = '' }, env = process.env) {
  for (const [key, value] of Object.entries({ model, account, mode, effort, strategy })) {
    if (!controls[key].enum.includes(value)) throw new Error('Invalid ' + key + '.');
  }
  const fixedEffort = effort !== 'auto';
  const intent = strategy === 'auto'
    ? infer(prompt, env.GEMINI_AUTO_TASK === '1' && mode === 'auto' && !fixedEffort && model !== 'hydrogen')
    : strategy;
  const task = mode === 'task' || (mode === 'auto' && !fixedEffort && model !== 'hydrogen' &&
    (intent === 'explore' || intent === 'execute'));
  if (task && fixedEffort) throw new Error('Task does not accept Chat effort.');
  if (model === 'hydrogen' && fixedEffort) throw new Error('Hydrogen does not accept Chat effort.');
  if (model === 'hydrogen' && task) throw new Error('Hydrogen is supported in Chat only.');
  const deep = intent === 'reason' || intent === 'verify';
  const preferCarbon = task || deep || ['precise', 'explore', 'execute'].includes(intent);
  const target = model !== 'auto' ? model : preferCarbon ? 'carbon' : 'neon';
  const level = task || target === 'hydrogen' ? undefined : fixedEffort ? effort :
    deep ? 'high' : target === 'carbon' || intent === 'economy' ? 'medium' : 'high';
  const profile = account !== 'auto' ? account :
    (task && env.GEMINI_TASK_ACCOUNT) || env[`GEMINI_${target.toUpperCase()}_ACCOUNT`] ||
    env.GEMINI_DEFAULT_ACCOUNT || 'primary';
  if (!['primary', 'secondary'].includes(profile)) throw new Error('Invalid account routing configuration.');
  return { model: target, account: profile, mode: task ? 'task' : 'chat', effort: level };
}
