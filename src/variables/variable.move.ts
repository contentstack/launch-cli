import { askOption } from '../core/prompt';
import type { UxLike } from '../core/prompt';

const MOVE_CHOICES = [
  { name: 'Move and keep the current value', value: 'keep' },
  { name: 'Move and enter a new value', value: 'new' },
  { name: 'Cancel', value: 'cancel' },
];

function moveQuestion(key: string): string {
  return `${key} is a variable. Move it to secrets? Its value can't be read back afterwards.`;
}

export type MoveAnswer = 'keep' | 'new' | 'cancel';

export async function askMove(ux: UxLike, key: string): Promise<MoveAnswer> {
  const answer = await askOption(ux, moveQuestion(key), MOVE_CHOICES);

  return answer === 'keep' || answer === 'new' ? answer : 'cancel';
}

export async function askMoveConfirmed(ux: UxLike, key: string): Promise<boolean> {
  const confirmed = await ux.inquire<boolean | undefined>({
    type: 'confirm',
    name: 'confirm',
    message: moveQuestion(key),
    default: false,
  });

  return confirmed === true;
}
