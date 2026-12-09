import 'dart:async';
import 'dart:io';

import 'package:audio_service/audio_service.dart';
import 'package:audio_session/audio_session.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../app/controller.dart';
import '../core/models.dart';

/// The phone's side of playback: keeps the music going with the screen off, shows what is playing
/// on the lock screen and in the notification with its controls, and steps aside for calls, other
/// apps and unplugged headphones.
class MediaSession extends BaseAudioHandler with SeekHandler {
  MediaSession._(this._app);
  final AppController _app;

  AudioSession? _session;
  Timer? _poll;
  String _shownPath = '';
  bool _shownPlaying = false;
  double _shownAt = 0;
  DateTime _shownWhen = DateTime.now();
  bool _resumeAfterInterruption = false;
  String _coverFile = '';

  /// Starts the session on Android and iOS; does nothing elsewhere.
  static Future<void> start(AppController app) async {
    if (!(Platform.isAndroid || Platform.isIOS)) return;
    try {
      final session = await AudioSession.instance;
      await session.configure(const AudioSessionConfiguration.music());
      final handler = await AudioService.init(
        builder: () => MediaSession._(app),
        config: const AudioServiceConfig(
          androidNotificationChannelId: 'media.vertixx.ascii_music.playback',
          androidNotificationChannelName: 'Playback',
          androidNotificationIcon: 'drawable/ic_notification',
          androidStopForegroundOnPause: true,
        ),
      );
      handler._attach(session);
    } catch (error) {
      // The player still works in the foreground without it.
      if (kDebugMode) debugPrint('media session: $error');
    }
  }

  void _attach(AudioSession session) {
    _session = session;
    _app.addListener(_sync);
    // Seeking and track ends do not always notify the app, so look twice a second as well.
    _poll = Timer.periodic(const Duration(milliseconds: 500), (_) => _sync());
    session.interruptionEventStream.listen((event) {
      if (event.begin) {
        // A call or another app's sound: pause, and pick up again afterwards if it was playing.
        if (event.type != AudioInterruptionType.duck && _playing) {
          _resumeAfterInterruption = true;
          _app.togglePlay();
        }
      } else if (_resumeAfterInterruption) {
        _resumeAfterInterruption = false;
        if (event.type == AudioInterruptionType.pause && !_playing) _app.togglePlay();
      }
    });
    // Headphones pulled out: stop rather than play out loud.
    session.becomingNoisyEventStream.listen((_) {
      if (_playing) _app.togglePlay();
    });
    _sync();
  }

  bool get _playing => _app.player.loaded && !_app.player.paused;

  void _sync() {
    final item = _app.currentItem;
    final player = _app.player;
    final playing = _playing;
    final at = player.time;
    final path = item?.path ?? '';

    if (path != _shownPath) {
      _shownPath = path;
      unawaited(_showItem(item));
    }
    // The system moves the position on by itself; only a jump (a seek) or a change of state needs telling.
    final expected = _shownAt + (_shownPlaying ? DateTime.now().difference(_shownWhen).inMilliseconds / 1000 * _app.settings.rate : 0);
    final shownReady = playbackState.value.processingState != AudioProcessingState.idle;
    if (playing == _shownPlaying && (at - expected).abs() < 1.5 && shownReady == (item != null)) {
      return;
    }
    if (playing && !_shownPlaying) unawaited(_session?.setActive(true));
    _shownPlaying = playing;
    _shownAt = at;
    _shownWhen = DateTime.now();
    playbackState.add(PlaybackState(
      controls: [MediaControl.skipToPrevious, if (playing) MediaControl.pause else MediaControl.play, MediaControl.skipToNext],
      systemActions: const {MediaAction.seek, MediaAction.seekForward, MediaAction.seekBackward},
      androidCompactActionIndices: const [0, 1, 2],
      processingState: item == null ? AudioProcessingState.idle : AudioProcessingState.ready,
      playing: playing,
      updatePosition: Duration(milliseconds: (at * 1000).round()),
      speed: _app.settings.rate,
    ));
  }

  Future<void> _showItem(QueueItem? item) async {
    if (item == null) {
      mediaItem.add(null);
      return;
    }
    final info = _app.nowPlaying;
    final same = info != null && info.path == item.path;
    mediaItem.add(MediaItem(
      id: item.path,
      title: same && info.title.isNotEmpty ? info.title : item.title,
      artist: same && info.artist.isNotEmpty ? info.artist : item.artist,
      album: same && info.album.isNotEmpty ? info.album : null,
      duration: item.duration > 0 ? Duration(milliseconds: (item.duration * 1000).round()) : null,
      artUri: same ? await _cover(info) : null,
    ));
    // The tags and length may only be known once the track has loaded: show them when they are.
    Future<void>.delayed(const Duration(seconds: 1), () {
      if (_shownPath == item.path && _app.nowPlaying?.path == item.path && !same) unawaited(_showItem(item));
    });
  }

  /// The cover as a file, since the system reads it from there. Only the current one is kept.
  Future<Uri?> _cover(TrackInfo info) async {
    final cover = info.cover;
    if (cover == null) return null;
    try {
      final name = 'cover-${sha1.convert(cover.bytes).toString().substring(0, 16)}.img';
      final file = File(p.join((await getTemporaryDirectory()).path, name));
      if (file.path != _coverFile) {
        if (!await file.exists()) await file.writeAsBytes(cover.bytes, flush: true);
        if (_coverFile.isNotEmpty) await File(_coverFile).delete().catchError((_) => File(_coverFile));
        _coverFile = file.path;
      }
      return Uri.file(file.path);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> play() async {
    if (!_playing) _app.togglePlay();
  }

  @override
  Future<void> pause() async {
    if (_playing) _app.togglePlay();
  }

  @override
  Future<void> skipToNext() async => _app.next();

  @override
  Future<void> skipToPrevious() async => _app.previous();

  @override
  Future<void> seek(Duration position) async => _app.player.seek(position.inMilliseconds / 1000);

  @override
  Future<void> stop() async {
    await pause();
    await super.stop();
  }

  void dispose() {
    _poll?.cancel();
    _app.removeListener(_sync);
  }
}
