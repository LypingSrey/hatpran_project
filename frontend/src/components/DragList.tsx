import Ionicons from '@expo/vector-icons/Ionicons';
import { useLayoutEffect, type ReactNode } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { type SharedValue, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { tickHaptic } from '@/lib/motion';
import { makeStyles, useColors } from '@/lib/theme';

const SETTLE = { duration: 180 };

/** `list` with the item at `from` taken out and put back at `to`. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * Rows that reorder by dragging the handle each row is given. Every row must be `rowHeight` tall, which keeps
 * the drop math simple; screen readers get Move up / Move down on the handle instead of a drag.
 */
export function DragList<T>({
  items,
  keyOf,
  rowHeight,
  renderRow,
  onMove,
}: {
  items: T[];
  keyOf: (item: T) => string | number;
  rowHeight: number;
  /** Draw the row and place `handle` in it. */
  renderRow: (item: T, index: number, handle: ReactNode) => ReactNode;
  onMove: (from: number, to: number) => void;
}) {
  const active = useSharedValue(-1);
  const dragY = useSharedValue(0);
  /** A dropped row is still sliding into place; a drag begun meanwhile waits for it. */
  const settling = useSharedValue(false);

  // The moved row has been drawn in its new place, so its offset can go back to zero in the same frame.
  useLayoutEffect(() => {
    active.set(-1);
    dragY.set(0);
    settling.set(false);
  }, [items, active, dragY, settling]);

  return (
    <View>
      {items.map((item, index) => (
        <DragRow
          key={keyOf(item)}
          index={index}
          count={items.length}
          rowHeight={rowHeight}
          active={active}
          dragY={dragY}
          settling={settling}
          onMove={onMove}
        >
          {(handle) => renderRow(item, index, handle)}
        </DragRow>
      ))}
    </View>
  );
}

function DragRow({
  index,
  count,
  rowHeight,
  active,
  dragY,
  settling,
  onMove,
  children,
}: {
  index: number;
  count: number;
  rowHeight: number;
  active: SharedValue<number>;
  dragY: SharedValue<number>;
  settling: SharedValue<boolean>;
  onMove: (from: number, to: number) => void;
  children: (handle: ReactNode) => ReactNode;
}) {
  const styles = useStyles();
  const c = useColors();

  const settle = (from: number, to: number) => {
    if (from === to) {
      active.set(-1);
      dragY.set(0);
      settling.set(false);
    } else {
      onMove(from, to);
    }
  };

  const pan = Gesture.Pan()
    .minDistance(0)
    .onStart(() => {
      if (settling.get() || active.get() !== -1) return;
      active.set(index);
      scheduleOnRN(tickHaptic);
    })
    .onUpdate((e) => {
      if (settling.get()) return;
      // Picked up on the first move that finds the list free, so a drag begun while the last row was still
      // settling carries on once it has.
      if (active.get() === -1) {
        active.set(index);
        scheduleOnRN(tickHaptic);
      }
      if (active.get() !== index) return;
      dragY.set(Math.min((count - 1 - index) * rowHeight, Math.max(-index * rowHeight, e.translationY)));
    })
    .onFinalize(() => {
      if (settling.get() || active.get() !== index) return;
      settling.set(true);
      const to = Math.min(count - 1, Math.max(0, Math.round(index + dragY.get() / rowHeight)));
      dragY.set(withTiming((to - index) * rowHeight, SETTLE, () => scheduleOnRN(settle, index, to)));
    });

  // The picked-up row follows the finger; the rows it passes slide one place to make room.
  const style = useAnimatedStyle(() => {
    const from = active.get();
    if (from === -1) return { zIndex: 0, transform: [{ translateY: 0 }, { scale: 1 }] };
    if (from === index) return { zIndex: 1, transform: [{ translateY: dragY.get() }, { scale: 1.02 }] };
    const to = Math.min(count - 1, Math.max(0, Math.round(from + dragY.get() / rowHeight)));
    const shift = from < index && index <= to ? -rowHeight : to <= index && index < from ? rowHeight : 0;
    return { zIndex: 0, transform: [{ translateY: withTiming(shift, SETTLE) }, { scale: 1 }] };
  });

  const handle = (
    <GestureDetector gesture={pan}>
      <View
        style={styles.handle}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={`Reorder, position ${index + 1} of ${count}`}
        accessibilityActions={[
          { name: 'decrement', label: 'Move down' },
          { name: 'increment', label: 'Move up' },
        ]}
        onAccessibilityAction={(e) => {
          const to = e.nativeEvent.actionName === 'increment' ? index - 1 : index + 1;
          if (to >= 0 && to < count) onMove(index, to);
        }}
      >
        <Ionicons name="reorder-three" size={24} color={c.textMuted} />
      </View>
    </GestureDetector>
  );

  return <Animated.View style={[{ height: rowHeight }, style]}>{children(handle)}</Animated.View>;
}

const useStyles = makeStyles(() => ({
  handle: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
}));
