import eslint from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

const EFFECT_HOOKS = ['useEffect', 'useLayoutEffect'];
const TIMER_APIS = ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback'];
const EFFECT_PATTERN = `/^(${EFFECT_HOOKS.join('|')})$/`;
const TIMER_PATTERN = `/^(${TIMER_APIS.join('|')})$/`;

export const effectBanMessage = 'Raw useEffect/useLayoutEffect is banned in src/components and src/screens. Derive the value during render (plain expressions or useMemo), do the work in the event handler that causes it, or move the side effect into a tested hook under src/hooks/ and call that hook.';
export const timerBanMessage = 'Imperative timers (setTimeout, setInterval, requestAnimationFrame, requestIdleCallback) are banned in src/components and src/screens. Derive state declaratively, or wrap the timer in a tested hook under src/hooks/ that owns scheduling and cleanup.';

export const effectBanFiles = ['src/components/**/*.{ts,tsx}', 'src/screens/**/*.{ts,tsx}'];

export const legacyEffectFiles = [
  'src/components/BuildStampFooter.tsx',
  'src/components/DayMap.tsx',
  'src/components/McpApprovalPanel.tsx',
  'src/components/PreviewMediaThumbs.tsx',
  'src/components/SharedAudioButton.tsx',
  'src/components/TabEmojiIcon.tsx',
  'src/components/ThingDetailPanel.tsx',
  'src/components/TripHeaderActions.tsx',
  'src/components/TripShell.tsx',
  'src/screens/DayByDayScreen.tsx',
  'src/screens/KeepsakeJourneyScreen.tsx',
];

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'test/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: effectBanFiles,
    ignores: legacyEffectFiles,
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: [{ name: 'react', importNames: EFFECT_HOOKS, message: effectBanMessage }] },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: `CallExpression[callee.name=${EFFECT_PATTERN}]`, message: effectBanMessage },
        { selector: `MemberExpression[property.name=${EFFECT_PATTERN}]`, message: effectBanMessage },
        { selector: `CallExpression[callee.name=${TIMER_PATTERN}]`, message: timerBanMessage },
        { selector: `MemberExpression[property.name=${TIMER_PATTERN}]`, message: timerBanMessage },
      ],
    },
  },
);
