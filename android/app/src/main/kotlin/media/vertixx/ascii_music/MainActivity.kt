package media.vertixx.ascii_music

import com.ryanheise.audioservice.AudioServiceActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

// AudioServiceActivity keeps one Flutter engine for the app and its background playback.
class MainActivity : AudioServiceActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        // Back on the main screen sends the app behind the others, as music players do, so
        // whatever is playing keeps playing.
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "ascii_music/app").setMethodCallHandler { call, result ->
            if (call.method == "background") {
                moveTaskToBack(true)
                result.success(true)
            } else {
                result.notImplemented()
            }
        }
    }
}
