import { useWorkspace } from '../state/workspace';

export function TypingLine({ typingKey }: { typingKey: string }) {
  const { typing, memberMap } = useWorkspace();
  const ids = typing.get(typingKey) ?? [];
  const names = ids.map((id) => memberMap.get(id)?.displayName ?? 'Someone');
  let text = '';
  if (names.length === 1) text = `${names[0]} is typing…`;
  else if (names.length === 2) text = `${names[0]} and ${names[1]} are typing…`;
  else if (names.length > 2) text = 'Several people are typing…';
  return (
    <div className="typing" aria-live="polite">
      {text}
    </div>
  );
}
