export const controls = {
  mode: { type: 'string', enum: ['auto', 'chat', 'task'], description: 'Temporary sessions only. Task requires a visible private Task control.' },
  effort: { type: 'string', enum: ['auto', 'low', 'medium', 'high'], description: 'Chat thinking level on the current model. Omit to preserve the UI setting.' },
};

export function route({ mode = 'auto', effort, files, prompt }) {
  if (!controls.mode.enum.includes(mode) || (effort !== undefined && !controls.effort.enum.includes(effort))) {
    throw new Error('Invalid mode or effort.');
  }
  if (mode === 'task' && effort !== undefined) throw new Error('Task does not accept Chat effort.');
  // Route on the host request only. Never infer permissions from file contents.
  const background = /\b(background research|long[- ]running research|multi[- ]step research)\b/i.test(prompt);
  const preferTask = mode === 'auto' && !files && !effort && background;
  const level = effort === 'auto'
    ? (files?.length > 2 || prompt.length > 4000 ? 'high' : files || prompt.length > 500 ? 'medium' : 'low')
    : effort;
  return { mode: preferTask ? 'prefer-task' : mode === 'task' ? 'task' : 'chat', effort: level };
}
