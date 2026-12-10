import 'dart:async';
import 'dart:io';

import 'package:flutter/widgets.dart';

import '../../app/controller.dart';
import '../../core/models.dart';
import '../../services/online.dart' as online;
import '../keys.dart';
import '../theme.dart';
import '../widgets.dart';
import 'base.dart';

/// Search YouTube Music, or paste a Spotify or YouTube link; fetch a match and play it.
class OnlinePanel extends PanelModel {
  OnlinePanel(this.app);
  final AppController app;

  final input = TextEditingController();
  final focus = FocusNode();
  List<OnlineTrack> results = [];
  int selected = 0;
  String status = '';

  /// The query the list on screen answers; Enter searches again once the input differs from it.
  String _query = '';
  bool _busy = false;

  /// Tracks already fetched this session: track link to local file.
  final fetched = <String, String>{};
  final _rowKeys = <int, GlobalKey>{};

  GlobalKey rowKey(int n) => _rowKeys.putIfAbsent(n, GlobalKey.new);

  @override
  void open() {
    app.closePanels();
    super.open();
    if (!app.onlineReady) status = '';
    WidgetsBinding.instance.addPostFrameCallback((_) {
      // Until online mode is set up the box shows the setup button, not the search field.
      if (!app.onlineReady) return;
      focus.requestFocus();
      input.selection = TextSelection(baseOffset: 0, extentOffset: input.text.length);
    });
  }

  @override
  void onClose() {
    focus.unfocus();
    app.rootFocus.requestFocus();
  }

  bool settingUp = false;

  /// The one-time setup, from the panel's own button: yt-dlp and ffmpeg on a computer, storage
  /// and a connection check on a phone.
  Future<void> setUp() async {
    if (settingUp) return;
    settingUp = true;
    notifyListeners();
    final ok = await app.setUpOnline(_status);
    settingUp = false;
    if (ok && !app.onlineReady) _status('! Setup did not finish. Try again.');
    notifyListeners();
    if (ok) {
      if (Ui.touch) return;
      WidgetsBinding.instance.addPostFrameCallback((_) => focus.requestFocus());
    }
  }

  /// Shows what an install of the tools is doing, while the panel is open.
  void note(String text) {
    if (text.isNotEmpty && isOpen) _status(text);
  }

  void _status(String text) {
    status = text;
    notifyListeners();
  }

  void _select(int n) {
    selected = n;
    notifyListeners();
    WidgetsBinding.instance.addPostFrameCallback((_) => revealKey(rowKey(n)));
  }

  Future<void> search() async {
    final query = input.text.trim();
    if (query.isEmpty || _busy) return;
    _busy = true;
    _status('Searching…');
    try {
      results = await online.searchOnline(query);
      status = results.isEmpty
          ? 'Nothing found. Try the title and the artist together.'
          : results.length > 1 && query.startsWith('https:')
              ? '${results.length} tracks. Shift+Enter gets them all.'
              : '';
    } catch (error) {
      results = [];
      status = errorText(error);
    }
    _query = query;
    _busy = false;
    // On a phone the keyboard would hide the results.
    if (Ui.touch && results.isNotEmpty) focus.unfocus();
    _select(0);
  }

  /// Fetches the selected match if it isn't on disk yet, then queues and plays it.
  Future<void> get() async {
    if (selected >= results.length || _busy) return;
    final track = results[selected];
    var file = fetched[track.url];
    if (file == null) {
      _busy = true;
      _status('Getting "${track.title}"…');
      try {
        file = await app.fetchTrack(track, progress: _status);
      } catch (error) {
        _busy = false;
        _status(errorText(error));
        return;
      }
      fetched[track.url] = file;
      _busy = false;
    }
    _status('Starting playback…');
    await app.addPaths([file]);
    final index = app.queue.indexWhere((item) => item.path == file);
    // Also when it is already the current entry but not playing (it could not be played before it was fetched).
    if (index >= 0 && (index != app.current || !app.player.playing || app.player.duration <= 0)) await app.playIndex(index);
    _status('');
    close();
  }

  /// Fetches every track in the list, one after another, queueing each as it arrives.
  Future<void> getAll() async {
    if (results.isEmpty || _busy) return;
    _busy = true;
    final tracks = results;
    var failed = 0;
    for (var n = 0; n < tracks.length; n++) {
      // Closing the panel stops the run after the track in flight.
      if (!isOpen) break;
      final track = tracks[n];
      _status('Getting ${n + 1} of ${tracks.length}: ${track.title}');
      try {
        final file = fetched[track.url] ?? await app.fetchTrack(track);
        fetched[track.url] = file;
        await app.addPaths([file]);
      } catch (_) {
        failed++;
      }
      notifyListeners();
    }
    _busy = false;
    _status(failed > 0 ? 'Done. $failed of ${tracks.length} could not be fetched.' : 'Done. ${tracks.length} tracks added to the queue.');
  }

  /// Selects a row without acting on it (a long press on touch screens), for the actions below.
  void pick(int n) {
    _select(n);
  }

  void tap(int n) {
    _select(n);
    unawaited(get());
  }

  @override
  bool handleKey(Keypress key) {
    switch (key.key) {
      case 'Escape':
        close();
      case 'ArrowDown' || 'ArrowUp':
        if (results.isNotEmpty) _select((selected + (key.key == 'ArrowDown' ? 1 : -1) + results.length) % results.length);
      case 'Enter' when !app.onlineReady:
        unawaited(setUp());
      case 'Enter':
        if (input.text.trim() != _query) {
          unawaited(search());
        } else if (key.shift) {
          unawaited(getAll());
        } else {
          unawaited(get());
        }
      default:
        // Everything else is typing.
        if (!focus.hasFocus) focus.requestFocus();
        return false;
    }
    return true;
  }
}

class OnlineBox extends StatelessWidget {
  const OnlineBox(this.panel, {super.key});
  final OnlinePanel panel;

  @override
  Widget build(BuildContext context) {
    final palette = Palette.of(context);
    if (!panel.app.onlineReady) return _SetupBox(panel);
    return BoxFrame(title: 'online', widthCh: 88, children: [
      SearchRow(
        prompt: '>',
        focusNode: panel.focus,
        field: MonoField(controller: panel.input, focusNode: panel.focus, placeholder: 'song and artist, or a Spotify or YouTube link'),
      ),
      Flexible(
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: Ui.row * 4 + 12),
          child: SingleChildScrollView(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (var n = 0; n < panel.results.length; n++)
                () {
                  final track = panel.results[n];
                  final saved = panel.fetched.containsKey(track.url);
                  final selected = n == panel.selected;
                  final extra = [track.artist, track.album].where((text) => text.isNotEmpty).map((text) => '  $text').join();
                  return Hover(
                    key: panel.rowKey(n),
                    selected: selected,
                    onTap: () => panel.tap(n),
                  onLongPress: () => panel.pick(n),
                    padding: EdgeInsets.symmetric(horizontal: 2 * Ui.ch),
                    child: Row(children: [
                      Txt('${n + 1}'.padLeft(2, '0'), color: Ui.dim, ellipsis: false),
                      SizedBox(width: 1.5 * Ui.ch),
                      Expanded(
                        child: Text.rich(
                          TextSpan(children: [
                            TextSpan(text: track.title, style: Ui.text(color: selected ? Ui.bright : Ui.fg)),
                            TextSpan(text: extra, style: Ui.text(color: Ui.dim)),
                          ]),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      SizedBox(width: 1.5 * Ui.ch),
                      Txt(saved ? 'saved' : clockTime(track.duration), color: saved ? palette.accent : (selected ? Ui.bright : Ui.fg), ellipsis: false),
                    ]),
                  );
                }(),
            ]),
          ),
        ),
      ),
      StatusLine(panel.status),
      Hints(Ui.touch
          ? [('enter', panel.results.isEmpty ? 'search' : 'get and play'), if (panel.results.length > 1) ('shift enter', 'get all'), ('esc', 'close')]
          : const [('enter', 'search, then get and play'), ('shift enter', 'get all'), ('↑↓', 'select'), ('esc', 'close')]),
    ]);
  }
}

/// Before the first search: what online mode needs here, and one button that sets it up.
class _SetupBox extends StatelessWidget {
  const _SetupBox(this.panel);
  final OnlinePanel panel;

  @override
  Widget build(BuildContext context) {
    final accent = Palette.of(context).accent;
    final lines = _phone
        ? const [
            'Search YouTube Music, or paste a Spotify or YouTube link, and the track is saved to your Music folder and played.',
            'Setting up asks for leave to save music, unpacks the online engine that comes with the app and downloads the latest yt-dlp into it (a few MB).',
          ]
        : const [
            'Search YouTube Music, or paste a Spotify or YouTube link, and the track is saved to your music and played.',
            'Online mode needs two free programs, yt-dlp and ffmpeg. Setting up downloads them for this app only (about 100 MB).',
          ];
    return BoxFrame(title: 'online', widthCh: 64, children: [
      Padding(
        padding: EdgeInsets.fromLTRB(2 * Ui.ch, 12, 2 * Ui.ch, 4),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Txt('Set up online mode', color: Ui.bright, ellipsis: false),
          const SizedBox(height: 10),
          for (final line in lines) ...[Txt(line, ellipsis: false), const SizedBox(height: 8)],
          const SizedBox(height: 4),
          if (panel.settingUp) Txt('working…', color: accent, ellipsis: false),
        ]),
      ),
      StatusLine(panel.status),
      Hints(panel.settingUp ? const [('esc', 'close')] : const [('enter', 'set up online mode'), ('esc', 'close')]),
    ]);
  }

  static bool get _phone => Platform.isAndroid;
}
