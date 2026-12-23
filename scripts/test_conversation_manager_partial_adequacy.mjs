#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GOAL_STATUSES,
  buildGenericAppManagerSnapshot,
  buildOpenThread,
  goalCountsAsDone,
  normalizeGoalEntry,
  selectNextGoalGap,
} from '../lib/shared/conversation-manager/index.js';
import {
  MANIFEST,
  SHARED_FILES,
  checkLocal,
} from './conversation-manager-sync.mjs';
import {
  evaluateVkAppConversationManager,
} from '../src/vacation/vk-conversation-manager.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('GOAL_STATUSES and goalCountsAsDone support partial, adequate, and declined statuses', () => {
  assert.deepEqual(GOAL_STATUSES, [
    'pending',
    'in_progress',
    'partial',
    'adequate',
    'declined',
    'done',
    'deferred',
    'not_applicable',
  ]);
  assert.equal(goalCountsAsDone({ status: 'adequate' }), true);
  assert.equal(goalCountsAsDone('adequate'), true);
  assert.equal(goalCountsAsDone({ status: 'declined' }), true);
  assert.equal(goalCountsAsDone('declined'), true);
  assert.equal(goalCountsAsDone({ status: 'done' }), true);
  assert.equal(goalCountsAsDone({ status: 'deferred' }), true);
  assert.equal(goalCountsAsDone({ status: 'not_applicable' }), true);
  assert.equal(goalCountsAsDone({ status: 'partial' }), false);
  assert.equal(goalCountsAsDone('partial'), false);
  assert.equal(goalCountsAsDone({ status: 'in_progress' }), false);
  assert.equal(goalCountsAsDone({ status: 'pending' }), false);
});

test('normalizeGoalEntry preserves and clips adequacyReason, attempts, maxAttempts, targetField, and lastQuestion', () => {
  const longReason = 'R'.repeat(250);
  const longField = 'f'.repeat(120);
  const longQuestion = 'Q'.repeat(300);

  const normalized = normalizeGoalEntry({
    id: 'stay_and_neighborhood',
    label: 'Stay & neighborhood',
    status: 'PARTIAL',
    doneWhen: 'Lodging confirmed',
    adequacyReason: longReason,
    attempts: 2,
    maxAttempts: 3,
    targetField: longField,
    lastQuestion: longQuestion,
  });
  assert.equal(normalized.status, 'partial');
  assert.equal(normalized.adequacyReason.length, 200);
  assert.equal(normalized.adequacyReason.endsWith('…'), true);
  assert.equal(normalized.attempts, 2);
  assert.equal(normalized.maxAttempts, 3);
  assert.equal(normalized.targetField.length, 80);
  assert.equal(normalized.targetField.endsWith('…'), true);
  assert.equal(normalized.lastQuestion.length, 240);
  assert.equal(normalized.lastQuestion.endsWith('…'), true);

  const snakeReason = normalizeGoalEntry({
    id: 'food_and_diet',
    label: 'Food & diet',
    status: 'partial',
    adequacy_reason: 'Only mentioned coffee; dietary restrictions still unclear.',
    attempts: 0,
    maxAttempts: 3,
  });
  assert.equal(snakeReason.adequacyReason, 'Only mentioned coffee; dietary restrictions still unclear.');
  assert.equal(snakeReason.attempts, 0);
  assert.equal(snakeReason.maxAttempts, 3);

  const invalidNumbers = normalizeGoalEntry({
    id: 'pace_and_rhythm',
    label: 'Pace & rhythm',
    status: 'adequate',
    attempts: -1,
    maxAttempts: 0,
  });
  assert.equal(invalidNumbers.status, 'adequate');
  assert.equal('attempts' in invalidNumbers, false);
  assert.equal('maxAttempts' in invalidNumbers, false);
  assert.equal('adequacyReason' in invalidNumbers, false);
  assert.equal('targetField' in invalidNumbers, false);
  assert.equal('lastQuestion' in invalidNumbers, false);

  const nonIntegerNumbers = normalizeGoalEntry({
    id: 'budget_and_transport',
    label: 'Budget & transport',
    status: 'declined',
    attempts: 1.5,
    maxAttempts: '3',
  });
  assert.equal(nonIntegerNumbers.status, 'declined');
  assert.equal('attempts' in nonIntegerNumbers, false);
  assert.equal('maxAttempts' in nonIntegerNumbers, false);
});

test('selectNextGoalGap Step 1b prioritizes partial_goal over in_progress and pending and re-targets filled fields', () => {
  const goalFieldMap = {
    destination_and_anchor: ['destination', 'anchors'],
    dates_and_length: ['dates', 'arrival_departure'],
    stay_and_neighborhood: ['lodging', 'neighborhood'],
    food_and_diet: ['food', 'diet'],
  };
  const goals = [
    { id: 'destination_and_anchor', label: 'Destination & anchor', status: 'adequate' },
    { id: 'dates_and_length', label: 'Dates & length', status: 'in_progress' },
    {
      id: 'stay_and_neighborhood',
      label: 'Stay & neighborhood',
      status: 'partial',
      adequacyReason: 'Said downtown only; unclear if hotel is already booked.',
      attempts: 1,
      maxAttempts: 3,
      targetField: 'lodging',
      lastQuestion: 'Have you picked a hotel yet?',
    },
    { id: 'food_and_diet', label: 'Food & diet', status: 'pending' },
  ];
  const openThreads = [
    buildOpenThread({
      id: 'thread-lodging',
      label: 'Confirm lodging booking status',
      status: 'active',
      goalId: 'stay_and_neighborhood',
      field: 'lodging',
    }),
  ];

  const pickedWithMissing = selectNextGoalGap({
    goals,
    missingFields: ['dates', 'food'],
    openThreads,
    goalFieldMap,
  });
  assert.equal(pickedWithMissing.reason, 'partial_goal');
  assert.equal(pickedWithMissing.goalId, 'stay_and_neighborhood');
  assert.equal(pickedWithMissing.field, 'lodging');
  assert.equal(pickedWithMissing.thread?.id, 'thread-lodging');
  assert.equal(pickedWithMissing.stopRecommended, false);

  const pickedWhenNoMissing = selectNextGoalGap({
    goals: [
      { id: 'destination_and_anchor', label: 'Destination', status: 'adequate' },
      {
        id: 'stay_and_neighborhood',
        label: 'Stay & neighborhood',
        status: 'partial',
        adequacyReason: 'Shallow lodging answer',
        attempts: 2,
        maxAttempts: 3,
        targetField: 'neighborhood',
      },
    ],
    missingFields: [],
    goalFieldMap,
  });
  assert.equal(pickedWhenNoMissing.reason, 'partial_goal');
  assert.equal(pickedWhenNoMissing.goalId, 'stay_and_neighborhood');
  assert.equal(pickedWhenNoMissing.field, 'neighborhood');

  const fallbackField = selectNextGoalGap({
    goals: [
      {
        id: 'stay_and_neighborhood',
        label: 'Stay & neighborhood',
        status: 'partial',
        targetField: 'unrelated_field',
      },
    ],
    missingFields: ['neighborhood'],
    goalFieldMap,
  });
  assert.equal(fallbackField.reason, 'partial_goal');
  assert.equal(fallbackField.field, 'neighborhood');

  const fallbackFirstField = selectNextGoalGap({
    goals: [{ id: 'stay_and_neighborhood', label: 'Stay & neighborhood', status: 'partial' }],
    missingFields: [],
    goalFieldMap,
  });
  assert.equal(fallbackFirstField.reason, 'partial_goal');
  assert.equal(fallbackFirstField.field, 'lodging');
});

test('selectNextGoalGap respects precedence around Step 1b: wrap_up > prioritized_goal > partial_goal, prerequisites, pause, and fieldless partial', () => {
  const goalFieldMap = {
    dates_and_length: ['dates', 'arrival_departure'],
    stay_and_neighborhood: ['lodging', 'neighborhood'],
    food_and_diet: ['food', 'diet'],
  };
  const goals = [
    { id: 'dates_and_length', label: 'Dates & length', status: 'pending' },
    {
      id: 'stay_and_neighborhood',
      label: 'Stay & neighborhood',
      status: 'partial',
      targetField: 'neighborhood',
    },
    { id: 'food_and_diet', label: 'Food & diet', status: 'pending' },
  ];

  const prioritized = selectNextGoalGap({
    goals,
    missingFields: ['dates', 'food'],
    goalFieldMap,
    goalOverrides: { prioritizeGoalIds: ['food_and_diet'] },
  });
  assert.equal(prioritized.reason, 'prioritized_goal');
  assert.equal(prioritized.goalId, 'food_and_diet');
  assert.equal(prioritized.field, 'food');

  const wrapUp = selectNextGoalGap({
    goals,
    missingFields: ['dates'],
    goalFieldMap,
    engagement: { wantsToStop: true },
  });
  assert.equal(wrapUp.reason, 'wrap_up');
  assert.equal(wrapUp.stopRecommended, true);
  assert.equal(wrapUp.goalId, null);

  const pausedPartial = selectNextGoalGap({
    goals,
    missingFields: ['dates', 'food'],
    goalFieldMap,
    goalOverrides: { pauseGoalIds: ['stay_and_neighborhood'] },
  });
  assert.equal(pausedPartial.reason, 'next_unmet_goal');
  assert.equal(pausedPartial.goalId, 'dates_and_length');

  const withPrereq = selectNextGoalGap({
    goals: [
      { id: 'stay_and_neighborhood', label: 'Stay & neighborhood', status: 'partial', targetField: 'neighborhood' },
    ],
    missingFields: ['lodging'],
    goalFieldMap,
    prerequisites: { neighborhood: ['lodging'] },
  });
  assert.equal(withPrereq.reason, 'partial_goal');
  assert.equal(withPrereq.field, 'lodging');

  const unmappedTarget = selectNextGoalGap({
    goals: [{ id: 'custom_area', label: 'Custom area', status: 'partial', targetField: 'custom_field' }],
    missingFields: [],
    goalFieldMap: {},
  });
  assert.equal(unmappedTarget.reason, 'partial_goal');
  assert.equal(unmappedTarget.goalId, 'custom_area');
  assert.equal(unmappedTarget.field, 'custom_field');

  const fieldlessPartial = selectNextGoalGap({
    goals: [{ id: 'custom_area', label: 'Custom area', status: 'partial' }],
    missingFields: [],
    goalFieldMap: {},
  });
  assert.equal(fieldlessPartial.reason, 'partial_goal');
  assert.equal(fieldlessPartial.goalId, 'custom_area');
  assert.equal(fieldlessPartial.field, null);

  const resolvedAfterCap = selectNextGoalGap({
    goals: [
      { id: 'stay_and_neighborhood', label: 'Stay & neighborhood', status: 'deferred', attempts: 3, maxAttempts: 3 },
      { id: 'food_and_diet', label: 'Food & diet', status: 'pending' },
    ],
    missingFields: ['food'],
    goalFieldMap,
  });
  assert.equal(resolvedAfterCap.reason, 'next_unmet_goal');
  assert.equal(resolvedAfterCap.goalId, 'food_and_diet');
});

test('buildGenericAppManagerSnapshot prefers partial for activeGoalId and counts adequate/declined as covered', () => {
  const snap = buildGenericAppManagerSnapshot({
    turn: 4,
    stage: 'planning',
    goals: [
      { id: 'g1', label: 'Destination', status: 'adequate', adequacyReason: 'City and dates confirmed', attempts: 1, maxAttempts: 3 },
      { id: 'g2', label: 'Budget', status: 'declined', adequacyReason: 'Traveler skipped budget' },
      { id: 'g3', label: 'Pace', status: 'in_progress' },
      {
        id: 'g4',
        label: 'Stay',
        status: 'partial',
        adequacyReason: 'Need neighborhood or booked hotel',
        attempts: 1,
        maxAttempts: 3,
        targetField: 'lodging',
        lastQuestion: 'Where are you thinking of staying?',
      },
    ],
  });

  assert.equal(snap.activeGoalId, 'g4');
  assert.equal(snap.coveredCount, 2);
  assert.equal(snap.totalCount, 4);
  const partialGoal = snap.goals.find((g) => g.id === 'g4');
  assert.equal(partialGoal.adequacyReason, 'Need neighborhood or booked hotel');
  assert.equal(partialGoal.attempts, 1);
  assert.equal(partialGoal.maxAttempts, 3);
  assert.equal(partialGoal.targetField, 'lodging');
  assert.equal(partialGoal.lastQuestion, 'Where are you thinking of staying?');
});

test('evaluateVkAppConversationManager stays backward compatible and supports partial follow-ups', () => {
  const baseEval = evaluateVkAppConversationManager({
    trip: {
      id: 'vk-partial-base',
      destination: 'Kyoto, Japan',
      start_date: '2027-05-01',
      end_date: '2027-05-05',
      metadata: {},
    },
    customerTurn: 'Two adults going to Kyoto, staying near Gion, relaxed mornings.',
    turnNumber: 1,
    env: {},
  });
  assert.equal(baseEval.snapshot.goals.find((g) => g.id === 'destination_and_anchor')?.status, 'done');
  assert.equal(baseEval.snapshot.goals.find((g) => g.id === 'dates_and_length')?.status, 'done');
  assert.equal(baseEval.snapshot.goals.find((g) => g.id === 'stay_and_neighborhood')?.status, 'done');

  const partialEval = evaluateVkAppConversationManager({
    trip: {
      id: 'vk-partial-followup',
      destination: 'Kyoto, Japan',
      start_date: '2027-05-01',
      end_date: '2027-05-05',
      metadata: {
        goalOverrides: {
          goals: {
            stay_and_neighborhood: {
              status: 'partial',
              adequacyReason: 'Mentioned Kyoto only; lodging status and neighborhood still unclear.',
              attempts: 1,
              maxAttempts: 3,
              targetField: 'neighborhood',
              lastQuestion: 'Have you booked a hotel yet?',
            },
            food_and_diet: { status: 'declined', adequacyReason: 'Traveler prefers to decide meals on the fly.' },
            pace_and_rhythm: { status: 'adequate', adequacyReason: 'Relaxed mornings confirmed.' },
          },
        },
      },
    },
    customerTurn: 'We arrive May 1 and depart May 5.',
    turnNumber: 2,
    env: {},
  });

  assert.equal(partialEval.activeGoalId, 'stay_and_neighborhood');
  assert.equal(partialEval.activeField, 'neighborhood');
  const stayGoal = partialEval.snapshot.goals.find((g) => g.id === 'stay_and_neighborhood');
  assert.equal(stayGoal.status, 'partial');
  assert.equal(stayGoal.adequacyReason, 'Mentioned Kyoto only; lodging status and neighborhood still unclear.');
  assert.equal(stayGoal.attempts, 1);
  assert.equal(stayGoal.maxAttempts, 3);
  assert.equal(stayGoal.targetField, 'neighborhood');
  assert.equal(stayGoal.lastQuestion, 'Have you booked a hotel yet?');
  assert.equal(partialEval.snapshot.goals.find((g) => g.id === 'food_and_diet')?.status, 'declined');
  assert.equal(partialEval.snapshot.goals.find((g) => g.id === 'pace_and_rhythm')?.status, 'adequate');
  assert.match(partialEval.guidance, /reframe from a different angle/i);
  assert.match(partialEval.guidance, /lodging status and neighborhood still unclear/i);
  assert.match(partialEval.guidance, /Have you booked a hotel yet\?/);
});

test('6-file shared conversation-manager layout passes SHA256SUMS and line-count invariants', () => {
  assert.equal(MANIFEST, 'lib/shared/conversation-manager/SHA256SUMS');
  assert.deepEqual(checkLocal(ROOT), []);
  const sharedJsFiles = SHARED_FILES.filter((rel) => rel.startsWith('lib/shared/conversation-manager/'));
  assert.equal(sharedJsFiles.length, 6);
  for (const rel of sharedJsFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const lines = src.endsWith('\n') ? src.split('\n').length - 1 : src.split('\n').length;
    assert.ok(lines <= 500, `${rel} must stay <= 500 lines (got ${lines})`);
    assert.equal(/\bprocess\.env\b/.test(src), false, `${rel} must not read process.env`);
    assert.equal(/\bfetch\s*\(/.test(src), false, `${rel} must not call fetch()`);
  }
});
