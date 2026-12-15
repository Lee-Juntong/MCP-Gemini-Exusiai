export const controls = {
  account: { type: 'string', enum: ['auto', 'primary', 'secondary'] },
  model: { type: 'string', enum: ['auto', 'neon', 'carbon'], description: 'Neon by default, Carbon for complex work and Task.' },
  mode: { type: 'string', enum: ['auto', 'chat', 'task'], description: 'Temporary sessions only. Task requires a visible private Task control.' },
  effort: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], description: 'Chat thinking level on the current model. Defaults to high in Chat.' },
};

export function route({ model = 'auto', account = 'auto', mode = 'auto', effort, files, prompt }) {
  if (!controls.account.enum.includes(account) || !controls.model.enum.includes(model) || !controls.mode.enum.includes(mode) || (effort !== undefined && !controls.effort.enum.includes(effort))) {
    throw new Error('Invalid mode or effort.');
  }
  if (mode === 'task' && effort !== undefined) throw new Error('Task does not accept Chat effort.');
  // Route on the host request only. Never infer permissions from file contents.
  const level = mode === 'task' ? undefined : !effort || effort === 'auto' ? 'high' : effort;
  const task = mode === 'task';
  if (task && model === 'neon') throw new Error('Task requires Carbon.');
  const complex = files?.length > 2 || prompt.length > 4000;
  const target = model === 'auto' ? (complex || task ? 'carbon' : 'neon') : model;
  const profile = account === 'auto' ? (target === 'neon' && process.env.GEMINI_SECONDARY_PROFILE ? 'secondary' : 'primary') : account;
  return { model: target, account: profile, mode: task ? 'task' : 'chat', effort: level };
}
