export const controls = {
  trace: { type: 'boolean', description: 'Include verified UI route for diagnostics.' },
  account: { type: 'string', enum: ['auto', 'primary', 'secondary'], description: 'Override account only on user request.' },
  model: { type: 'string', enum: ['auto', 'neon', 'carbon'], description: 'Carbon by default, Neon fallback on the same profile.' },
  mode: { type: 'string', enum: ['task'], description: 'Saved Task only. Deletion requested after collection.' },
};

export function route({model='auto',account='auto',mode='task',effort='auto',strategy='auto'},env=process.env) {
  // Never silently convert an explicit private Chat request to a saved conversation.
  if (!['task','auto'].includes(mode) || effort !== 'auto' || strategy !== 'auto')
    throw new Error('Saved Task only. Keep simple work local. Omit Chat effort and strategy.');
  if (!controls.model.enum.includes(model)) throw new Error('Invalid Task model.');
  const target = model === 'auto' ? 'carbon' : model;
  const profile = account !== 'auto' ? account :
    env.GEMINI_TASK_ACCOUNT || env[`GEMINI_${target.toUpperCase()}_ACCOUNT`] ||
    env.GEMINI_DEFAULT_ACCOUNT || 'primary';
  if (!['primary', 'secondary'].includes(profile)) throw new Error('Invalid account routing configuration.');
  return { model: target, account: profile, mode:'task', effort:undefined };
}
