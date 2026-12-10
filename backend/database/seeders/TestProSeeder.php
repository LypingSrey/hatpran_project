<?php

namespace Database\Seeders;

use App\Models\Exercise;
use App\Models\PersonalRecord;
use App\Models\User;
use App\Models\WorkoutTemplate;
use Illuminate\Database\Seeder;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use RuntimeException;

/**
 * A demo account with two months of history: 3–5 workouts a week rotating through
 * Push, Pull, Leg, Arm and Cardio templates, with weights creeping up over time.
 * Re-running replaces the account. Its password is public, so it never runs in production. Run: php artisan db:seed --class=TestProSeeder
 */
class TestProSeeder extends Seeder
{
    private const TIMEZONE = 'Asia/Phnom_Penh';

    private const WEEKS = 8;

    /** Template => [exercise name, target sets, target reps, starting kg (null = no weight)]. */
    private const TEMPLATES = [
        'Push Day' => [
            ['Bench Press', 4, 8, 70],
            ['Incline Bench Press', 3, 10, 55],
            ['Overhead Press', 3, 8, 40],
            ['Lateral Raise', 3, 15, 10],
            ['Tricep Pushdown', 3, 12, 25],
        ],
        'Pull Day' => [
            ['Deadlift', 3, 5, 120],
            ['Pull Up', 3, 8, null],
            ['Barbell Row', 3, 8, 60],
            ['Lat Pulldown', 3, 10, 55],
            ['Face Pull', 3, 15, 20],
        ],
        'Leg Day' => [
            ['Squat', 4, 6, 95],
            ['Romanian Deadlift', 3, 8, 80],
            ['Leg Press', 3, 10, 160],
            ['Lying Leg Curl', 3, 12, 40],
            ['Standing Calf Raise', 4, 15, 60],
        ],
        'Arm Day' => [
            ['Barbell Curl', 3, 10, 30],
            ['Skull Crusher', 3, 10, 25],
            ['Hammer Curl', 3, 12, 14],
            ['Cable Overhead Tricep Extension', 3, 12, 20],
            ['Incline Dumbbell Curl', 3, 12, 10],
            ['Tricep Dip', 3, 10, null],
        ],
        'Cardio Day' => [
            ['Running (Treadmill)', 1, null, null],
            ['Cycling', 1, null, null],
            ['Rowing', 1, null, null],
            ['Jump Rope', 3, null, null],
            ['Plank', 3, null, null],
        ],
    ];

    public function run(): void
    {
        if (app()->isProduction()) {
            throw new RuntimeException('TestProSeeder creates an account with a public password and must not run in production.');
        }

        mt_srand(42); // Same history on every run.

        DB::transaction(function () {
            User::where('email', 'testpro@gmail.com')->delete(); // Cascades to workouts, templates and records.

            $user = User::create(['name' => 'Test Pro', 'email' => 'testpro@gmail.com', 'password' => '12345678']);
            $user->forceFill(['created_at' => now()->subWeeks(self::WEEKS + 1)])->save();

            $exercises = Exercise::whereNull('user_id')
                ->whereIn('name', collect(self::TEMPLATES)->flatten(1)->pluck(0))
                ->get()->keyBy('name');

            $templates = [];
            foreach (self::TEMPLATES as $name => $rows) {
                $templates[$name] = $template = $user->workoutTemplates()->create(['name' => $name]);
                foreach ($rows as $order => [$exercise, $sets, $reps]) {
                    $template->exercises()->create([
                        'exercise_id' => $exercises[$exercise]->id,
                        'order' => $order,
                        'target_sets' => $sets,
                        'target_reps' => $reps,
                    ]);
                }
            }

            $rotation = array_keys(self::TEMPLATES);
            $firstMonday = Carbon::now(self::TIMEZONE)->startOfWeek()->subWeeks(self::WEEKS);
            $session = 0;

            for ($week = 0; $week < self::WEEKS; $week++) {
                $days = (array) array_rand(range(0, 6), mt_rand(3, 5));
                foreach ($days as $day) {
                    $startedAt = $firstMonday->copy()->addWeeks($week)->addDays($day)
                        ->setTime(mt_rand(0, 1) ? 6 : 17, mt_rand(0, 59));
                    // Progress runs 0 → 1 across the two months.
                    $progress = ($week * 7 + $day) / (self::WEEKS * 7);
                    $name = $rotation[$session++ % count($rotation)];
                    $this->logWorkout($user, $templates[$name], $exercises, $startedAt, $progress);
                }
            }

            PersonalRecord::recalculate($user->id, $exercises->pluck('id'));
        });
    }

    private function logWorkout(User $user, WorkoutTemplate $template, $exercises, Carbon $startedAt, float $progress): void
    {
        $duration = mt_rand(45, 80) * 60;
        $workout = $user->workouts()->create([
            'workout_template_id' => $template->id,
            'name' => $template->name,
            'started_at' => $startedAt->copy()->utc(),
            'completed_at' => $startedAt->copy()->addSeconds($duration)->utc(),
            'duration_seconds' => $duration,
        ]);

        foreach (self::TEMPLATES[$template->name] as $order => [$name, $setCount, $reps, $kg]) {
            $exercise = $exercises[$name];
            // Plain bodyweight on an exercise that can be weighted is logged as 0 kg, as the app asks for.
            $kg ??= $exercise->exercise_type === 'weighted_bodyweight' ? 0 : null;
            $workoutExercise = $workout->workoutExercises()->create(['exercise_id' => $exercise->id, 'order' => $order]);

            // A lighter warmup before the first, heaviest lift.
            $sets = $order === 0 && $kg ? [['warmup', $kg * 0.5, $reps + 2]] : [];
            for ($i = 0; $i < $setCount; $i++) {
                $sets[] = ['normal', $kg === null ? null : $kg * (1 + 0.1 * $progress), $reps ? max(1, $reps - mt_rand(0, $i)) : null];
            }

            foreach ($sets as $number => [$type, $weight, $setReps]) {
                $workoutExercise->sets()->create([
                    'set_number' => $number + 1,
                    'set_type' => $type,
                    'weight_kg' => $weight === null ? null : round($weight / 2.5) * 2.5,
                    'is_completed' => true,
                    ...$this->measurement($exercise->exercise_type, $setReps, $progress),
                ]);
            }
        }

        $template->increment('times_used');
        $template->update(['last_used_at' => $workout->started_at]);
    }

    /** The fields each exercise type records besides weight. */
    private function measurement(string $type, ?int $reps, float $progress): array
    {
        return match ($type) {
            'distance_duration' => [
                'distance_meters' => $meters = mt_rand(30, 50) * 100,
                'duration_seconds' => (int) ($meters * (0.36 - 0.03 * $progress)), // ~6 min/km, getting quicker.
            ],
            'duration' => ['duration_seconds' => (int) (mt_rand(45, 75) * (1 + 0.3 * $progress))],
            default => ['reps' => $reps],
        };
    }
}
