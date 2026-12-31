package ai.ironbee.hopper;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.os.Bundle;
import android.util.Log;
import android.view.Choreographer;
import android.view.MotionEvent;
import android.view.View;

import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/**
 * Hopper: the test game the Android backend is checked on, as runner.html is for the browser. A square runs on the ground,
 * obstacles come from the right at intervals a Random draws (seeded from the clock, as a store game's is), a tap jumps, and
 * touching an obstacle ends the game ("GAME OVER"; a tap after 0.5 s starts again). The score — obstacles passed — is drawn
 * at the top left. Time is the vsync's frame time, simulated in fixed 16 ms steps, at most 250 ms of it a frame: what a
 * game engine does, so a game stopped for longer jumps 250 ms when it goes on. Each frame's state is also written to logcat
 * (tag HOPPER), for the measurements only: the backend reads the screen.
 *
 * MenuActivity is the same game behind the way in a store game has: a native dialog ("Welcome to Hopper", Play), then a
 * title drawn on the game's own canvas ("TAP TO START") — what finding the way in is checked on.
 */
public class MainActivity extends Activity {
    /** The way in first: a dialog, then the title. */
    protected boolean menu() {
        return false;
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        final GameView view = new GameView(this, menu());
        setContentView(view);
        if (menu()) {
            new AlertDialog.Builder(this)
                .setTitle("Welcome to Hopper")
                .setMessage("Jump over the red blocks.")
                .setCancelable(false)
                .setPositiveButton("Play", (dialog, which) -> view.showTitle())
                .show();
        }
    }

    static final class Obstacle {
        float x;
        final float h;

        Obstacle(float x, float h) {
            this.x = x;
            this.h = h;
        }
    }

    static final class GameView extends View implements Choreographer.FrameCallback {
        private static final float STEP_S = 0.016f;
        private static final float MAX_FRAME_S = 0.25f;
        private static final float GROUND = 0.75f;
        private static final float SIZE = 0.06f;
        private static final float GRAVITY = 3.2f;
        private static final float JUMP = -1.45f;
        private static final float SPEED = 0.45f;

        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Random random = new Random(System.nanoTime());
        private final List<Obstacle> obstacles = new ArrayList<>();
        private long lastFrameNanos = 0;
        private float carry = 0;
        private float y = 0;
        private float vy = 0;
        private float nextSpawn = 1.0f;
        private float time = 0;
        private float overAt = -1;
        private int score = 0;
        private int frames = 0;
        private boolean jumpWanted = false;
        /** The way in: 2 while the dialog is up, 1 on the title, 0 playing. */
        private int before;

        GameView(Context context, boolean menu) {
            super(context);
            before = menu ? 2 : 0;
            Choreographer.getInstance().postFrameCallback(this);
        }

        void showTitle() {
            before = 1;
        }

        private void restart() {
            obstacles.clear();
            y = 0;
            vy = 0;
            nextSpawn = 1.0f;
            overAt = -1;
            score = 0;
        }

        private void tick() {
            time += STEP_S;
            if (before > 0 || overAt >= 0) {
                return;
            }
            if (jumpWanted && y >= 0) {
                vy = JUMP;
            }
            jumpWanted = false;
            vy += GRAVITY * STEP_S;
            y = Math.min(0, y + vy * STEP_S);
            if (y >= 0) {
                vy = 0;
            }
            nextSpawn -= STEP_S;
            if (nextSpawn <= 0) {
                obstacles.add(new Obstacle(1.05f, 0.05f + random.nextFloat() * 0.06f));
                nextSpawn = 0.9f + random.nextFloat() * 1.3f;
            }
            float aspect = getHeight() == 0 ? 2 : (float) getHeight() / getWidth();
            float px = 0.2f;
            float size = SIZE;
            for (int i = obstacles.size() - 1; i >= 0; i--) {
                Obstacle o = obstacles.get(i);
                o.x -= SPEED * STEP_S;
                if (o.x < -0.1f) {
                    obstacles.remove(i);
                    score++;
                    continue;
                }
                boolean overlapX = o.x < px + size && o.x + 0.05f > px;
                // heights are in screen heights; the player's bottom is y (≤ 0, in widths) above the ground
                boolean overlapY = -y / aspect < o.h;
                if (overlapX && overlapY) {
                    overAt = time;
                }
            }
        }

        @Override
        public void doFrame(long frameTimeNanos) {
            if (lastFrameNanos != 0) {
                carry += Math.min(MAX_FRAME_S, (frameTimeNanos - lastFrameNanos) / 1e9f);
                while (carry >= STEP_S) {
                    tick();
                    carry -= STEP_S;
                }
            }
            lastFrameNanos = frameTimeNanos;
            frames++;
            Log.i("HOPPER", "t=" + Math.round(time * 1000) + " score=" + score + " over=" + (overAt >= 0) + " y=" + Math.round(y * 1000)
                + " before=" + before + " nano=" + (System.nanoTime() / 1000000) + " uptime=" + android.os.SystemClock.uptimeMillis() + " obstacles=" + obstacles.size() + (obstacles.isEmpty() ? "" : " x0=" + Math.round(obstacles.get(0).x * 1000)));
            invalidate();
            Choreographer.getInstance().postFrameCallback(this);
        }

        @Override
        public boolean onTouchEvent(MotionEvent event) {
            if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
                if (before > 0) {
                    if (before == 1) {
                        before = 0;
                    }
                } else if (overAt >= 0) {
                    if (time - overAt > 0.5f) {
                        restart();
                    }
                } else {
                    jumpWanted = true;
                }
            }
            return true;
        }

        @Override
        protected void onDraw(Canvas canvas) {
            int w = getWidth();
            int h = getHeight();
            canvas.drawColor(Color.rgb(16, 24, 40));
            paint.setColor(Color.rgb(120, 120, 130));
            canvas.drawRect(0, GROUND * h, w, GROUND * h + 6, paint);
            paint.setColor(Color.rgb(60, 220, 90));
            float size = SIZE * w;
            float bottom = GROUND * h + y * w;
            canvas.drawRect(0.2f * w, bottom - size, 0.2f * w + size, bottom, paint);
            paint.setColor(Color.rgb(230, 60, 60));
            for (Obstacle o : obstacles) {
                canvas.drawRect(o.x * w, GROUND * h - o.h * h, o.x * w + 0.05f * w, GROUND * h, paint);
            }
            paint.setColor(Color.WHITE);
            if (before > 0) {
                paint.setTextSize(0.1f * w);
                paint.setTextAlign(Paint.Align.CENTER);
                canvas.drawText("TAP TO START", w / 2f, 0.45f * h, paint);
                paint.setTextAlign(Paint.Align.LEFT);
                return;
            }
            paint.setTextSize(0.08f * w);
            canvas.drawText(String.valueOf(score), 0.05f * w, 0.1f * h, paint);
            if (overAt >= 0) {
                paint.setTextSize(0.12f * w);
                paint.setTextAlign(Paint.Align.CENTER);
                canvas.drawText("GAME OVER", w / 2f, 0.45f * h, paint);
                paint.setTextAlign(Paint.Align.LEFT);
            }
        }
    }
}
