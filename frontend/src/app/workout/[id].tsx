import Ionicons from '@expo/vector-icons/Ionicons';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Keyframe, LayoutAnimationConfig } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { DragList, moveItem } from '@/components/DragList';
import { ExercisePicker } from '@/components/ExercisePicker';
import { RestTimerBar, useRestTimer } from '@/components/RestTimer';
import { SetRow } from '@/components/SetRow';
import { Button, Card, ErrorBanner, Field, Loading, useText } from '@/components/ui';
import { api, type SetInput } from '@/lib/api';
import { confirm, showError } from '@/lib/dialogs';
import { useAuth } from '@/lib/auth';
import { easeOut, enter, enterAfter, finishHaptic, motionCurve } from '@/lib/motion';
import {
  countsTowardVolume,
  formatClock,
  formatDate,
  formatDuration,
  formatNumber,
  formatRecordValue,
  formatTime,
  recordLabels,
  setFieldsFor,
} from '@/lib/format';
import { fonts, makeStyles, radius, spacing, type, useColors } from '@/lib/theme';
import type { Exercise, ExerciseSet, PersonalRecord, Workout, WorkoutExercise } from '@/lib/types';
import { previousSetHint } from '@/lib/previousSets';
import { getItem, setItem } from '@/lib/storage';
import { useApi } from '@/lib/useApi';

export default function WorkoutScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const workoutId = Number(id);

  // A swiped-away set waiting out its Undo offer; leaving the screen deletes it for good.
  const pendingDelete = useRef<{ set: ExerciseSet; commit: () => Promise<void> } | null>(null);
  /** Settles once every set delete already sent has been answered. */
  const deletesSent = useRef<Promise<unknown>>(Promise.resolve());
  const undo = useRef<() => void>(() => {});
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [undoLabel, setUndoLabel] = useState<string | null>(null);

  // A swiped-away set leaves the list at once but is only deleted on the server once the Undo offer lapses,
  // another set is swiped, the workout is reloaded, finished or deleted, or the screen is left.
  const commitPendingDelete = async () => {
    clearTimeout(undoTimer.current);
    const pending = pendingDelete.current;
    pendingDelete.current = null;
    setUndoLabel(null);
    if (pending) deletesSent.current = Promise.all([deletesSent.current, pending.commit()]);
    await deletesSent.current;
  };

  // Loading waits for the swiped-away set to be deleted; otherwise the server would send it back.
  const { data, error, isLoading, refresh, setData } = useApi(async () => {
    await commitPendingDelete();
    return api.workout(workoutId);
  }, [workoutId]);
  const [newRecords, setNewRecords] = useState<PersonalRecord[] | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [reorderOpen, setReorderOpen] = useState(false);
  const [addingExercises, setAddingExercises] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const rest = useRestTimer(workoutId, data?.data ? !data.data.is_completed : false);
  const styles = useStyles();
  const t = useText();
  const c = useColors();
  const insets = useSafeAreaInsets();
  // Short phones (iPhone SE, many Androids) get a tighter summary so the first card's Add set stays above Finish.
  const compact = useWindowDimensions().height < 740;

  const workout = data?.data;

  useEffect(
    () => () => {
      clearTimeout(undoTimer.current);
      void pendingDelete.current?.commit();
    },
    [],
  );

  // The set gestures have no visible control, so a tip explains them until it is dismissed once.
  const [showSetTip, setShowSetTip] = useState(false);
  useEffect(() => {
    void getItem(SET_TIP_KEY).then((seen) => setShowSetTip(!seen));
  }, []);
  const dismissSetTip = () => {
    setShowSetTip(false);
    void setItem(SET_TIP_KEY, '1');
  };

  // Live timer while the workout is in progress.
  useEffect(() => {
    if (!workout || workout.is_completed) return;
    const tick = () => setElapsed(Math.max(0, (Date.now() - new Date(workout.started_at).getTime()) / 1000));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [workout]);

  if (isLoading && !workout) return <Loading />;
  if (!workout) {
    return (
      <View style={styles.page}>
        <ErrorBanner message={error ?? 'Workout not found.'} onRetry={refresh} />
      </View>
    );
  }

  // Totals are derived locally so they update as sets are ticked, before any refetch.
  const allSets = (workout.exercises ?? []).flatMap((we) => we.sets ?? []);
  const completedSets = allSets.filter((s) => s.is_completed);
  const totalVolume = (workout.exercises ?? [])
    .filter((we) => countsTowardVolume(we.exercise?.exercise_type ?? 'weight_reps'))
    .flatMap((we) => we.sets ?? [])
    .filter((s) => s.is_completed)
    .reduce((sum, s) => sum + (s.weight_kg ?? 0) * (s.reps ?? 0), 0);
  // Volume means nothing in a session with no weighted exercise (cardio, bodyweight), so it is left out there.
  const tracksVolume = (workout.exercises ?? []).some((we) => {
    const exerciseType = we.exercise?.exercise_type ?? 'weight_reps';
    return countsTowardVolume(exerciseType) && setFieldsFor(exerciseType).some((f) => f.field === 'weight_kg');
  });
  // The next set to do in this session: the first unticked one, in order.
  const currentSetId = workout.is_completed ? null : (allSets.find((s) => !s.is_completed)?.id ?? null);

  // The first unticked set other than the one just done, named for the rest reminder.
  const nextSetAfter = (done: ExerciseSet): string | undefined => {
    for (const we of workout.exercises ?? []) {
      const next = (we.sets ?? []).find((s) => !s.is_completed && s.id !== done.id);
      if (next) return `${we.exercise?.name ?? 'Exercise'}, set ${next.set_number}`;
    }
    return undefined;
  };

  const replaceWorkout = (updater: (w: Workout) => Workout) =>
    setData((current) => (current ? { data: updater(current.data) } : current));

  // Sets are always numbered 1, 2, 3 by place: while a delete waits out its Undo, the server's numbers still
  // count the set that is gone from the list.
  const renumber = (sets: ExerciseSet[]) =>
    sets.map((s, i) => (s.set_number === i + 1 ? s : { ...s, set_number: i + 1 }));

  const replaceSets = (workoutExerciseId: number, updater: (sets: ExerciseSet[]) => ExerciseSet[]) =>
    replaceWorkout((w) => ({
      ...w,
      exercises: w.exercises?.map((we) =>
        we.id === workoutExerciseId ? { ...we, sets: renumber(updater(we.sets ?? [])) } : we,
      ),
    }));

  /** Puts a set back where it was, unless a reload already has. */
  const insertSet = (workoutExerciseId: number, set: ExerciseSet, index: number) =>
    replaceSets(workoutExerciseId, (sets) =>
      sets.some((s) => s.id === set.id) ? sets : [...sets.slice(0, index), set, ...sets.slice(index)],
    );

  // Show the change at once (ticks turn green without waiting on gym signal), then take the server's
  // version; if the save fails, put the set back as it was and say so.
  const saveSet = async (we: WorkoutExercise, set: ExerciseSet, changes: SetInput) => {
    // Ticking a set during the session starts the rest before the next one.
    const startsRest = changes.is_completed && !set.is_completed && !workout.is_completed;
    if (startsRest) rest.start(nextSetAfter(set));
    replaceSets(we.id, (sets) => sets.map((s) => (s.id === set.id ? { ...s, ...changes } : s)));
    try {
      const { data: updated } = await api.updateSet(set.id, changes);
      replaceSets(we.id, (sets) => sets.map((s) => (s.id === updated.id ? updated : s)));
    } catch (e) {
      replaceSets(we.id, (sets) => sets.map((s) => (s.id === set.id ? set : s)));
      // The set wasn't saved, so neither is the rest it started (or its "rest is over" reminder).
      if (startsRest) rest.stop();
      showError(e);
    }
  };

  const addSet = async (we: WorkoutExercise) => {
    // Pre-fill with the previous set so the next one is a single tap.
    const last = we.sets?.at(-1);
    const prefill: SetInput = last
      ? {
          weight_kg: last.weight_kg,
          reps: last.reps,
          distance_meters: last.distance_meters,
          duration_seconds: last.duration_seconds,
        }
      : {};
    try {
      const { data: created } = await api.addSet(we.id, prefill);
      replaceSets(we.id, (sets) => [...sets, created]);
    } catch (e) {
      showError(e);
    }
  };

  // Take the set off at once and number the rest 1, 2, 3 as the server will; if the delete fails, put it back.
  const removeSet = async (we: WorkoutExercise, set: ExerciseSet) => {
    const index = (we.sets ?? []).findIndex((s) => s.id === set.id);
    replaceSets(we.id, (sets) => sets.filter((s) => s.id !== set.id));
    try {
      await api.deleteSet(set.id);
    } catch (e) {
      insertSet(we.id, set, index);
      showError(e);
    }
  };

  const swipeRemoveSet = (we: WorkoutExercise, set: ExerciseSet) => {
    void commitPendingDelete();
    const index = (we.sets ?? []).findIndex((s) => s.id === set.id);
    const putBack = () => insertSet(we.id, set, index);
    replaceSets(we.id, (sets) => sets.filter((s) => s.id !== set.id));
    pendingDelete.current = {
      set,
      commit: () =>
        api.deleteSet(set.id).then(
          () => undefined,
          (e) => {
            putBack();
            showError(e);
          },
        ),
    };
    undo.current = putBack;
    setUndoLabel(`Set ${set.set_number} deleted`);
    undoTimer.current = setTimeout(() => void commitPendingDelete(), UNDO_MS);
  };

  const undoDelete = () => {
    clearTimeout(undoTimer.current);
    pendingDelete.current = null;
    setUndoLabel(null);
    undo.current();
  };

  const deleteSet = (we: WorkoutExercise, set: ExerciseSet) =>
    confirm('Delete set?', `Set ${set.set_number} will be removed.`, 'Delete', () => removeSet(we, set));

  // Add the picked exercises to the end of the workout, in the order they were picked, each with three blank
  // sets as when starting a workout. Stops at the first failure so the list never ends up out of order.
  const addExercises = async (picked: Exercise[]) => {
    setPickerOpen(false);
    setAddingExercises(true);
    try {
      for (const exercise of picked) {
        const { data: created } = await api.addWorkoutExercise(workout.id, {
          exercise_id: exercise.id,
          sets: [{}, {}, {}],
        });
        replaceWorkout((w) => ({ ...w, exercises: [...(w.exercises ?? []), created] }));
      }
    } catch (e) {
      showError(e);
    } finally {
      setAddingExercises(false);
    }
  };

  // Take the exercise off at once; if the delete fails, put it back where it was.
  const removeExercise = (we: WorkoutExercise) =>
    confirm(
      'Remove exercise?',
      `${we.exercise?.name ?? 'This exercise'} and its sets will be removed from this workout.`,
      'Remove',
      async () => {
        // A set still waiting out its Undo may belong to this exercise, so it goes first.
        await commitPendingDelete();
        const index = (workout.exercises ?? []).findIndex((e) => e.id === we.id);
        replaceWorkout((w) => ({ ...w, exercises: w.exercises?.filter((e) => e.id !== we.id) }));
        try {
          await api.deleteWorkoutExercise(we.id);
        } catch (e) {
          replaceWorkout((w) => {
            const rest = w.exercises ?? [];
            return { ...w, exercises: [...rest.slice(0, index), we, ...rest.slice(index)] };
          });
          showError(e);
        }
      },
    );

  // Show the new order at once and save each exercise's new place; if any save fails, reload the real order.
  const reorderExercises = async (ordered: WorkoutExercise[]) => {
    setReorderOpen(false);
    const moved = ordered.filter((we, index) => we.order !== index);
    if (moved.length === 0) return;
    // Only the order comes from the sheet. Sets saved and exercises added while it was open stay as they are now.
    const place = new Map(ordered.map((we, index) => [we.id, index]));
    replaceWorkout((w) => ({
      ...w,
      exercises: (w.exercises ?? [])
        .map((we) => ({ ...we, order: place.get(we.id) ?? we.order }))
        .sort((a, b) => (place.get(a.id) ?? ordered.length) - (place.get(b.id) ?? ordered.length)),
    }));
    try {
      await Promise.all(moved.map((we) => api.moveWorkoutExercise(we.id, ordered.indexOf(we))));
    } catch (e) {
      refresh();
      showError(e);
    }
  };

  const finish = async () => {
    const pending = allSets.filter((s) => !s.is_completed).length;
    const doFinish = async () => {
      setFinishing(true);
      await commitPendingDelete();
      try {
        const response = await api.completeWorkout(workout.id);
        setData(() => ({ data: response.data }));
        setNewRecords(response.personal_records);
        rest.stop();
        finishHaptic();
      } catch (e) {
        showError(e);
      } finally {
        setFinishing(false);
      }
    };
    if (pending > 0) {
      confirm(
        'Finish workout?',
        `${pending} set${pending === 1 ? ' is' : 's are'} not ticked and won't count toward volume or records.`,
        'Finish',
        doFinish,
        { destructive: false },
      );
    } else {
      await doFinish();
    }
  };

  const remove = () =>
    confirm('Delete workout?', 'This workout and its sets will be permanently deleted.', 'Delete', async () => {
      await commitPendingDelete();
      try {
        await api.deleteWorkout(workout.id);
        rest.stop();
        router.back();
      } catch (e) {
        showError(e);
      }
    });

  const progress = allSets.length > 0 ? completedSets.length / allSets.length : 0;

  return (
    <View style={styles.flex}>
      <Stack.Screen
        options={{
          title: '',
          headerRight: () => (
            <Pressable
              onPress={() => router.push(`/workout/edit/${workout.id}`)}
              accessibilityRole="button"
              accessibilityLabel="Edit workout details"
              hitSlop={12}
              style={styles.headerButton}
            >
              <Text style={styles.headerAction}>Edit</Text>
            </Pressable>
          ),
        }}
      />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScrollView
          contentContainerStyle={[styles.page, !workout.is_completed && { paddingBottom: 190 + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
        >
          {/* Rows already there when the screen opens just appear; only sets added or removed afterwards animate. */}
          <LayoutAnimationConfig skipEntering skipExiting>
            <View style={[styles.titleBlock, compact && styles.titleBlockCompact]}>
              <Text style={t.title}>{workout.name}</Text>
              <Text style={t.muted}>
                {formatDate(workout.started_at)} · Started {formatTime(workout.started_at)}
                {workout.template ? ` · ${workout.template.name}` : ''}
              </Text>
            </View>

            {/* How it went, in the lifter's words. A finished workout without any keeps the box as a way to add it. */}
            {workout.notes || workout.is_completed ? (
              <Pressable
                onPress={() => router.push(`/workout/edit/${workout.id}`)}
                style={({ pressed }) => pressed && styles.descriptionPressed}
                accessibilityRole="button"
                accessibilityLabel={workout.notes ? `Description: ${workout.notes}` : 'Add a description'}
                accessibilityHint="Opens the workout's details to edit"
              >
                <Card style={styles.description}>
                  <Text style={t.caption}>Description</Text>
                  <Text style={workout.notes ? t.body : t.muted}>{workout.notes || 'Add how the workout went'}</Text>
                </Card>
              </Pressable>
            ) : null}

            <Card style={[styles.summary, compact && styles.summaryCompact]}>
              <View style={styles.summaryRow}>
                <View style={styles.summaryMain}>
                  <Text style={t.caption}>{workout.is_completed ? 'Duration' : 'Elapsed'}</Text>
                  <Text style={[t.figure, compact && styles.figureCompact]}>
                    {formatClock(workout.is_completed ? (workout.duration_seconds ?? 0) : elapsed)}
                  </Text>
                </View>
                <View style={styles.summaryStats}>
                  {tracksVolume ? (
                    <View style={styles.stat}>
                      <Text style={t.stat}>{formatNumber(totalVolume, 0)}</Text>
                      <Text style={t.caption}>kg volume</Text>
                    </View>
                  ) : null}
                  <View style={styles.stat}>
                    <Text style={t.stat}>
                      {completedSets.length}/{allSets.length}
                    </Text>
                    <Text style={t.caption}>sets done</Text>
                  </View>
                </View>
              </View>
              <View
                style={styles.progressTrack}
                accessibilityRole="progressbar"
                accessibilityLabel="Sets done"
                accessibilityValue={{ min: 0, max: allSets.length, now: completedSets.length }}
              >
                <Animated.View
                  style={[
                    styles.progressFill,
                    {
                      // Scaling instead of resizing keeps the fill off the layout pass.
                      transform: [{ scaleX: progress }],
                      transitionProperty: 'transform',
                      transitionDuration: 250,
                      transitionTimingFunction: easeOut,
                    },
                  ]}
                />
              </View>
            </Card>

            {(workout.exercises ?? []).length === 0 ? (
              <Card>
                <Text style={t.muted}>This workout has no exercises.</Text>
              </Card>
            ) : null}

            {(workout.exercises ?? []).map((we, exerciseIndex) => {
              const exerciseType = we.exercise?.exercise_type ?? 'weight_reps';
              const detail = [we.exercise?.muscle_group?.name, we.exercise?.equipment?.name].filter(Boolean).join(' · ');
              return (
                <Card key={we.id} style={styles.exercise}>
                  <View style={styles.exerciseHeadRow}>
                    <View style={styles.exerciseHead}>
                      <Text style={t.heading} accessibilityRole="header">
                        {we.exercise?.name ?? 'Exercise'}
                      </Text>
                      {detail ? <Text style={t.caption}>{detail}</Text> : null}
                      {we.notes ? <Text style={t.muted}>{we.notes}</Text> : null}
                    </View>
                    {(workout.exercises ?? []).length > 1 ? (
                      <Pressable
                        onPress={() => setReorderOpen(true)}
                        accessibilityRole="button"
                        accessibilityLabel="Reorder exercises"
                        hitSlop={8}
                        style={styles.headerIcon}
                      >
                        <Ionicons name="reorder-three" size={24} color={c.textMuted} />
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => removeExercise(we)}
                      accessibilityRole="button"
                      accessibilityLabel={`Remove ${we.exercise?.name ?? 'exercise'}`}
                      hitSlop={8}
                      style={styles.removeExercise}
                    >
                      <Ionicons name="close" size={22} color={c.textMuted} />
                    </Pressable>
                  </View>

                  <View style={styles.columns}>
                    <Text style={[t.column, styles.setColumn]}>Set</Text>
                    {setFieldsFor(exerciseType).map(({ field, label }) => (
                      <Text key={field} style={[t.column, styles.fieldColumn]}>
                        {label}
                      </Text>
                    ))}
                    <Text style={[t.column, styles.tickColumn]}>Done</Text>
                  </View>

                  {/* A card added mid-session shows its first sets at once; only sets added later animate. */}
                  <LayoutAnimationConfig skipEntering>
                    <View style={styles.sets}>
                      {(we.sets ?? []).map((set, index, sets) => (
                        <SetRow
                          key={set.id}
                          set={set}
                          exerciseType={exerciseType}
                          isCurrent={set.id === currentSetId}
                          hints={previousSetHint(sets, index, we.previous_sets) ?? (index > 0 ? sets[index - 1] : {})}
                          onSave={(changes) => saveSet(we, set, changes)}
                          onDelete={() => deleteSet(we, set)}
                          onRemove={() => swipeRemoveSet(we, set)}
                        />
                      ))}
                    </View>
                  </LayoutAnimationConfig>

                  <Button
                    title="Add set"
                    icon="add"
                    variant="secondary"
                    onPress={() => addSet(we)}
                    style={styles.addSet}
                  />
                  {exerciseIndex === 0 && showSetTip && !workout.is_completed ? (
                    <View style={styles.tip}>
                      <Ionicons name="information-circle" size={20} color={c.accent} />
                      <Text style={[t.caption, styles.tipText]}>
                        Tap a set number to make it a warmup, drop or failure set. Swipe a set left to delete it.
                      </Text>
                      <Pressable
                        onPress={dismissSetTip}
                        accessibilityRole="button"
                        accessibilityLabel="Dismiss tip"
                        hitSlop={8}
                        style={styles.tipClose}
                      >
                        <Ionicons name="close" size={18} color={c.textMuted} />
                      </Pressable>
                    </View>
                  ) : null}
                </Card>
              );
            })}

            <Button
              title="Add exercise"
              icon="add"
              variant="secondary"
              onPress={() => setPickerOpen(true)}
              loading={addingExercises}
            />

            {showSetTip ? null : (
              <Text style={[t.caption, styles.hint]}>
                Tap a set number to switch warmup, drop or failure. Swipe a set left to delete it.
              </Text>
            )}

            <Button title="Delete workout" variant="danger" onPress={remove} />
          </LayoutAnimationConfig>
        </ScrollView>
      </KeyboardAvoidingView>

      <ReorderExercises
        visible={reorderOpen}
        exercises={workout.exercises ?? []}
        onClose={() => setReorderOpen(false)}
        onDone={(ordered) => void reorderExercises(ordered)}
      />

      <ExercisePicker
        visible={pickerOpen}
        excludeIds={(workout.exercises ?? []).flatMap((we) => (we.exercise ? [we.exercise.id] : []))}
        onClose={() => setPickerOpen(false)}
        onDone={(picked) => void addExercises(picked)}
      />

      {newRecords ? (
        <WorkoutComplete
          workout={workout}
          volume={tracksVolume ? totalVolume : null}
          setsDone={completedSets.length}
          records={newRecords}
          onDone={() => {
            // Back to the Workouts tab, where the finished workout now heads the history.
            router.dismissAll();
            router.navigate('/');
          }}
        />
      ) : null}

      {/* Finish sits under the thumb for the whole session. */}
      {!workout.is_completed ? (
        <View style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, spacing.lg) }]}>
          {undoLabel ? <UndoBar label={undoLabel} onUndo={undoDelete} /> : null}
          <RestTimerBar timer={rest} />
          <Button title="Finish workout" onPress={finish} loading={finishing} />
        </View>
      ) : undoLabel ? (
        <View style={[styles.floatingUndo, { bottom: Math.max(insets.bottom, spacing.lg) }]}>
          <UndoBar label={undoLabel} onUndo={undoDelete} />
        </View>
      ) : null}
    </View>
  );
}

const REORDER_ROW = 64;
const UNDO_MS = 5000;

function UndoBar({ label, onUndo }: { label: string; onUndo: () => void }) {
  const styles = useStyles();
  const t = useText();
  return (
    <Animated.View entering={enter} style={styles.undoBar} accessibilityLiveRegion="polite">
      <Text style={[t.body, styles.undoText]}>{label}</Text>
      <Pressable onPress={onUndo} accessibilityRole="button" hitSlop={8} style={styles.undoButton}>
        <Text style={styles.headerAction}>Undo</Text>
      </Pressable>
    </Animated.View>
  );
}
const SET_TIP_KEY = 'hatpran.setTipSeen';

/** The exercises as short rows, so the whole workout fits on screen while they're dragged into a new order. */
function ReorderExercises({
  visible,
  exercises,
  onClose,
  onDone,
}: {
  visible: boolean;
  exercises: WorkoutExercise[];
  onClose: () => void;
  onDone: (ordered: WorkoutExercise[]) => void;
}) {
  const styles = useStyles();
  const t = useText();
  const [list, setList] = useState(exercises);
  const [shownFor, setShownFor] = useState(false);
  // Start from the workout's current order each time the sheet opens.
  if (visible !== shownFor) {
    setShownFor(visible);
    if (visible) setList(exercises);
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      {/* A Modal is its own window on Android, out of reach of the app's gesture root. */}
      <GestureHandlerRootView style={styles.flex}>
        <SafeAreaView style={styles.flex} edges={['top', 'bottom']}>
          <View style={styles.sheetHeader}>
            <Button title="Cancel" variant="ghost" onPress={onClose} />
            <Text style={t.heading}>Reorder exercises</Text>
            <Button title="Done" variant="ghost" onPress={() => onDone(list)} />
          </View>
          <Text style={[t.muted, styles.sheetHint]}>Drag the handles to change the order.</Text>
          <ScrollView contentContainerStyle={styles.sheetBody}>
            <Card flush>
              <DragList
                items={list}
                keyOf={(we) => we.id}
                rowHeight={REORDER_ROW}
                onMove={(from, to) => setList((current) => moveItem(current, from, to))}
                renderRow={(we, index, handle) => (
                  <View style={[styles.reorderRow, index > 0 && styles.reorderDivider]}>
                    {handle}
                    <View style={styles.flexText}>
                      <Text style={t.body} numberOfLines={1}>
                        {we.exercise?.name ?? 'Exercise'}
                      </Text>
                      <Text style={t.caption}>
                        {(we.sets ?? []).length} set{(we.sets ?? []).length === 1 ? '' : 's'}
                      </Text>
                    </View>
                  </View>
                )}
              />
            </Card>
          </ScrollView>
        </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  );
}

// The check settles in from 80% rather than growing out of nothing. The web only fades, for the reason in `enter`.
const badgeIn =
  Platform.OS === 'web'
    ? enter
    : new Keyframe({
        0: { opacity: 0, transform: [{ scale: 0.8 }] },
        100: { opacity: 1, transform: [{ scale: 1 }], easing: motionCurve },
      }).duration(300);

/**
 * Full-screen congratulations after Finish: the session's totals, any new records and a box for notes on how it
 * went, then back to Workouts.
 */
function WorkoutComplete({
  workout,
  volume,
  setsDone,
  records,
  onDone,
}: {
  workout: Workout;
  /** Null when the session had no weighted exercise. */
  volume: number | null;
  setsDone: number;
  records: PersonalRecord[];
  onDone: () => void;
}) {
  const styles = useStyles();
  const t = useText();
  const c = useColors();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const firstName = user?.name.trim().split(/\s+/)[0];
  const [notes, setNotes] = useState(workout.notes ?? '');
  const [saving, setSaving] = useState(false);
  const leaving = useRef(false);
  const exercises = (workout.exercises ?? []).filter((we) => we.sets?.some((s) => s.is_completed)).length;
  const stats = [
    { value: formatDuration(workout.duration_seconds), label: 'Duration' },
    ...(volume === null ? [] : [{ value: formatNumber(volume, 0), label: 'kg volume' }]),
    { value: String(setsDone), label: setsDone === 1 ? 'set' : 'sets' },
    { value: String(exercises), label: exercises === 1 ? 'exercise' : 'exercises' },
  ];

  // Save the notes on the way out; if that fails, stay here with the text kept so it can be tried again.
  // The ref, not `saving`, stops a second Done or Android back press that lands before the next render.
  const done = async () => {
    if (leaving.current) return;
    leaving.current = true;
    const trimmed = notes.trim() || null;
    if (trimmed !== (workout.notes ?? null)) {
      setSaving(true);
      try {
        await api.updateWorkout(workout.id, { notes: trimmed });
      } catch (e) {
        leaving.current = false;
        setSaving(false);
        showError(e);
        return;
      }
    }
    onDone();
  };

  return (
    <Modal visible animationType="fade" onRequestClose={() => void done()} statusBarTranslucent>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.done, { paddingTop: insets.top + spacing.xl, paddingBottom: Math.max(insets.bottom, spacing.lg) }]}
      >
        <ScrollView contentContainerStyle={styles.doneBody} keyboardShouldPersistTaps="handled">
          <Animated.View entering={badgeIn} style={styles.doneBadge}>
            <Ionicons name="checkmark" size={48} color={c.onSuccess} />
          </Animated.View>
          <Animated.View entering={enterAfter(120)} style={styles.doneHead}>
            <Text style={[t.largeTitle, styles.center]} accessibilityRole="header">
              Workout complete
            </Text>
            <Text style={[t.muted, styles.center]}>
              {firstName ? `Nice work, ${firstName}. ` : 'Nice work. '}
              {workout.name} is in the books.
            </Text>
          </Animated.View>

          <Animated.View entering={enterAfter(200)} style={styles.doneCards}>
            <Card style={styles.doneStats}>
              {stats.map((stat) => (
                <View key={stat.label} style={styles.doneStat}>
                  <Text style={t.stat}>{stat.value}</Text>
                  <Text style={t.caption}>{stat.label}</Text>
                </View>
              ))}
            </Card>

            <Field
              label="How did the workout go?"
              value={notes}
              onChangeText={setNotes}
              placeholder="Energy, form, anything to remember next time (optional)"
              multiline
              style={styles.notes}
            />

            {records.length > 0 ? (
              <Card style={styles.finished}>
                <View style={styles.finishedHead}>
                  <Ionicons name="trophy" size={22} color={c.record} />
                  <Text style={t.heading}>
                    {records.length} new personal record{records.length === 1 ? '' : 's'}
                  </Text>
                </View>
                {records.map((r) => (
                  <View key={r.id} style={styles.recordLine}>
                    <Text style={[t.body, styles.recordName]}>
                      {r.exercise?.name} · {recordLabels[r.record_type]}
                    </Text>
                    <Text style={styles.highlighted}>{formatRecordValue(r.record_type, r.value)}</Text>
                  </View>
                ))}
              </Card>
            ) : (
              <Text style={[t.muted, styles.center]}>No new records this time. Keep pushing.</Text>
            )}
          </Animated.View>
        </ScrollView>

        <Button title="Done" onPress={() => void done()} loading={saving} />
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = makeStyles((c) => ({
  flex: { flex: 1, backgroundColor: c.background },
  page: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xs,
    paddingBottom: spacing.xxxl,
    gap: spacing.md,
  },
  titleBlock: { gap: 2, paddingHorizontal: spacing.xs, marginBottom: spacing.xs },
  description: { gap: spacing.xs },
  descriptionPressed: { opacity: 0.7 },
  summary: { gap: spacing.md, padding: spacing.lg + 2 },
  summaryCompact: { gap: spacing.sm, padding: spacing.md + 2 },
  figureCompact: { fontSize: 36, lineHeight: 42 },
  titleBlockCompact: { marginBottom: 0 },
  summaryRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: spacing.md },
  summaryMain: { gap: 2, flexShrink: 1 },
  summaryStats: { flexDirection: 'row', gap: spacing.lg },
  stat: { alignItems: 'flex-end' },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: c.surfaceMuted, overflow: 'hidden' },
  progressFill: { height: 6, width: '100%', borderRadius: 3, backgroundColor: c.success, transformOrigin: 'left' },
  exercise: { gap: spacing.md },
  exerciseHeadRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  exerciseHead: { gap: 2, flex: 1 },
  removeExercise: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -10, marginRight: -10 },
  undoBar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingLeft: spacing.lg,
    borderRadius: radius.lg,
    backgroundColor: c.surfaceMuted,
  },
  undoText: { flex: 1 },
  undoButton: { minHeight: 48, justifyContent: 'center', paddingHorizontal: spacing.lg },
  floatingUndo: { position: 'absolute', left: spacing.lg, right: spacing.lg },
  tip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    padding: spacing.md,
    paddingRight: spacing.xs,
    borderRadius: radius.lg,
    backgroundColor: c.accentSoft,
  },
  tipText: { flex: 1, color: c.text },
  tipClose: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginTop: -10 },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.sm,
    minHeight: 52,
  },
  sheetHint: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  sheetBody: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xxxl },
  reorderRow: {
    height: REORDER_ROW,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingLeft: spacing.xs,
    paddingRight: spacing.lg,
    backgroundColor: c.surface,
  },
  reorderDivider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.rule },
  flexText: { flex: 1, gap: 2 },
  columns: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.xs + 2 },
  setColumn: { width: 36, textAlign: 'center' },
  fieldColumn: { flex: 1, textAlign: 'center' },
  tickColumn: { width: 44, textAlign: 'center' },
  sets: { gap: spacing.xs },
  addSet: { minHeight: 44 },
  hint: { textAlign: 'center', paddingHorizontal: spacing.lg, marginTop: spacing.sm },
  headerAction: { fontFamily: fonts.semibold, fontSize: 17, color: c.accent },
  // Phones inset header buttons themselves; the web header does not.
  headerButton: { paddingHorizontal: Platform.OS === 'web' ? spacing.lg : 0 },
  bottomBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    backgroundColor: c.background,
    borderTopWidth: 1,
    borderTopColor: c.rule,
  },
  finished: { gap: spacing.sm },
  finishedHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  recordLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 36 },
  recordName: { flex: 1 },
  done: { flex: 1, backgroundColor: c.background, paddingHorizontal: spacing.lg, gap: spacing.lg },
  doneBody: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', gap: spacing.xl, paddingVertical: spacing.xl },
  doneBadge: {
    width: 96,
    height: 96,
    borderRadius: radius.round,
    backgroundColor: c.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doneHead: { gap: spacing.sm, alignItems: 'center', maxWidth: 360 },
  doneCards: { alignSelf: 'stretch', gap: spacing.md },
  doneStats: { flexDirection: 'row', justifyContent: 'space-around', gap: spacing.sm, paddingVertical: spacing.lg },
  doneStat: { alignItems: 'center', gap: 2 },
  center: { textAlign: 'center' },
  notes: { minHeight: 96, paddingTop: spacing.sm, textAlignVertical: 'top' },
  highlighted: {
    ...type.bodyStrong,
    fontVariant: ['tabular-nums'],
    color: c.onHighlight,
    backgroundColor: c.highlight,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    overflow: 'hidden',
  },
}));
