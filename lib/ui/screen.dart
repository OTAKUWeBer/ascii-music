import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:ui' as ui;

import 'package:desktop_drop/desktop_drop.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:window_manager/window_manager.dart';

import '../app/controller.dart';
import '../art/ascii_view.dart';
import '../core/lyrics.dart';
import '../services/files.dart' as files;
import '../services/paths.dart';
import 'bar.dart';
import 'keys.dart';
import 'lyrics_view.dart';
import 'panels/about.dart';
import 'panels/equalizer.dart';
import 'panels/help.dart';
import 'panels/library.dart';
import 'panels/menu.dart';
import 'panels/online.dart';
import 'panels/playlists.dart';
import 'panels/tour.dart';
import 'queue_panel.dart';
import 'theme.dart';
import 'widgets.dart';

/// Ticks once per drawn frame, for the parts of the screen that follow the music.
class _Frame extends ChangeNotifier {
  void tick() => notifyListeners();
}

class Screen extends StatefulWidget {
  const Screen(this.app, {super.key});
  final AppController app;

  @override
  State<Screen> createState() => _ScreenState();
}

class _ScreenState extends State<Screen> with SingleTickerProviderStateMixin, WindowListener {
  late final Ticker _ticker;
  final _frame = _Frame();
  Duration _last = Duration.zero;
  late final AppLifecycleListener _lifecycle;

  AppController get app => widget.app;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker(_tick)..start();
    // Buttons that stand for a key (the hints, on touch screens) press it through here.
    KeyRelay.handler = app.handleKey;
    _lifecycle = AppLifecycleListener(onPause: app.persist, onDetach: app.persist, onHide: app.persist);
    if (isDesktop) {
      windowManager.addListener(this);
      unawaited(windowManager.setPreventClose(true));
    }
  }

  @override
  void dispose() {
    _ticker.dispose();
    _lifecycle.dispose();
    if (isDesktop) windowManager.removeListener(this);
    super.dispose();
  }

  /// Saves where playback is before the window goes.
  @override
  void onWindowClose() async {
    app.persist();
    await windowManager.setPreventClose(false);
    await windowManager.close();
  }

  void _tick(Duration elapsed) {
    final dt = math.min(0.1, (elapsed - _last).inMicroseconds / 1e6);
    _last = elapsed;
    if (app.recorder.active) app.view.redraw();
    app.view.render(app.player.levels(), dt);
    _frame.tick();
  }

  KeyEventResult _onKey(FocusNode node, KeyEvent event) {
    final key = Keypress.from(event);
    if (key == null) return KeyEventResult.ignored;
    if (Keypress.modified) return KeyEventResult.ignored;
    if (app.handleKey(key)) return KeyEventResult.handled;
    // A key nobody used must not wander off to move the focus, unless it is typing.
    // (A text field has the focus whenever the root does not.)
    final typing = FocusManager.instance.primaryFocus != app.rootFocus;
    return typing ? KeyEventResult.ignored : KeyEventResult.handled;
  }

  /// On touch screens the art is the big control: double tap plays or pauses, a sideways swipe
  /// changes track, up opens the queue, down the lyrics, a long press the menu.
  Widget _artGestures(Widget child) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onDoubleTap: Ui.touch ? app.togglePlay : (isDesktop ? app.toggleMini : null),
        onTap: Ui.touch ? app.pointerMoved : null,
        onLongPress: Ui.touch ? () => app.show(app.menu.open) : null,
        onHorizontalDragEnd: Ui.touch ? (details) => _swipe(details.primaryVelocity ?? 0, horizontal: true) : null,
        onVerticalDragEnd: Ui.touch ? (details) => _swipe(details.primaryVelocity ?? 0, horizontal: false) : null,
        child: child,
      );

  void _swipe(double velocity, {required bool horizontal}) {
    if (velocity.abs() < 250) return;
    if (horizontal) {
      velocity < 0 ? app.next() : app.previous();
    } else if (velocity < 0) {
      app.toggleQueue(true);
    } else {
      app.toggleLyrics(true);
    }
  }

  /// Android's back gesture closes what is open, then leaves.
  void _back() {
    if (app.anyPanelOpen) {
      app.closePanels();
    } else if (app.queueOpen) {
      app.toggleQueue(false);
    } else if (app.cinema) {
      app.toggleCinema();
    } else if (app.lyricsOpen) {
      app.toggleLyrics(false);
    } else if (app.ambient) {
      app.toggleAmbient();
    } else if (app.mini) {
      app.toggleMini();
    } else {
      unawaited(SystemNavigator.pop());
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: app,
      builder: (context, _) {
        final accent = Ui.accentFor(app.settings.theme);
        return Palette(
          accent: accent,
          hazy: app.settings.look == 'hazy',
          child: PopScope(
            canPop: false,
            onPopInvokedWithResult: (didPop, _) {
              if (!didPop) _back();
            },
            child: Focus(
              focusNode: app.rootFocus,
              autofocus: true,
              onKeyEvent: _onKey,
              child: DropTarget(
                enable: isDesktop,
                onDragEntered: (_) {
                  app.dragOver = true;
                  app.changed();
                },
                onDragExited: (_) {
                  app.dragOver = false;
                  app.changed();
                },
                onDragDone: (details) async {
                  app.dragOver = false;
                  app.changed();
                  final paths = [for (final file in details.files) file.path];
                  await app.addPaths(await files.expandPaths(paths));
                },
                child: Container(
                  color: Ui.bg,
                  child: SafeArea(
                    child: MouseRegion(
                      onHover: (_) => app.pointerMoved(),
                      child: LayoutBuilder(builder: (context, constraints) => _layout(context, constraints.biggest)),
                    ),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _layout(BuildContext context, Size size) {
    // A phone held upright gets a player of its own; cinema, ambient and landscape use the grid layout.
    if (Ui.touch && !app.ambient && !app.cinema && !app.mini && size.height > size.width * 1.25) return _phone(size);
    final hazy = app.settings.look == 'hazy';
    final cinema = app.cinema;
    final ambient = app.ambient;
    final mini = app.mini;
    // An upright phone keeps its own controls in cinema and ambient too.
    final phone = Ui.touch && size.height > size.width * 1.25;
    final barH = phone ? _PhoneControls.height : (mini ? Ui.miniBarH : Ui.barH);
    final full = ambient || cinema;
    // A phone or tablet has no window to name or move: no title bar.
    final top = Ui.touch ? 0.0 : Ui.titleH;
    final children = <Widget>[];

    // The cover's own colours, blurred past recognition and dimmed; it lifts a little on each beat.
    if (cinema || hazy) children.add(Positioned.fill(child: _Backdrop(app, _frame)));

    // The art.
    Rect artRect;
    var cineNarrow = false;
    if (cinema) {
      cineNarrow = size.width + 4 < 760;
      final side = cineNarrow ? math.min(size.width * 0.56, size.height * 0.3) : math.min(size.width * 0.4, size.height - top - 150);
      final left = cineNarrow ? size.width / 2 - side / 2 : size.width * 0.25 - side / 2;
      final artTop = cineNarrow ? top + 10 : size.height / 2 - side / 2 - 40;
      artRect = Rect.fromLTWH(left, artTop, math.max(1, side), math.max(1, side));
    } else if (ambient) {
      artRect = Offset.zero & size;
    } else {
      artRect = Rect.fromLTRB(0, top, size.width, math.max(top + 1, size.height - barH));
    }
    children.add(Positioned.fromRect(
      rect: artRect,
      child: Listener(
        onPointerSignal: (event) => wheelVolume(event, app),
        child: _artGestures(
          Container(
            foregroundDecoration: cinema ? BoxDecoration(border: Border.all(color: Ui.rule)) : null,
            child: Stack(fit: StackFit.expand, children: [
              _Art(app),
              if (app.dragOver) const Padding(padding: EdgeInsets.all(6), child: _DashedBorder()),
            ]),
          ),
        ),
      ),
    ));

    // Text set over the art: each block is a solid corner box.
    if (!full && !app.lyricsOpen) {
      children.add(Positioned(top: top, right: 0, child: _Clock(app, _frame)));
    }
    if (cinema) {
      children.add(Positioned(
        left: artRect.left,
        top: artRect.bottom + 10,
        width: artRect.width,
        child: _CineInfo(app, _frame),
      ));
    } else if (app.showEmpty) {
      if (!ambient) children.add(Positioned(left: 0, bottom: barH, child: _Empty(_frame, size.width)));
    } else {
      children.add(Positioned(left: 0, bottom: ambient ? 0 : barH, child: _Hud(app, _frame, size.width)));
    }

    // The full lyrics view.
    if (app.lyricsOpen) {
      final style = cinema ? (cineNarrow ? LyricsStyle.cinemaNarrow : LyricsStyle.cinema) : LyricsStyle.normal;
      final Rect rect;
      if (cinema && cineNarrow) {
        rect = Rect.fromLTRB(0, top + artRect.height + 96, size.width, size.height);
      } else if (cinema) {
        rect = Rect.fromLTRB(size.width / 2, top, size.width, size.height);
      } else if (ambient) {
        rect = Offset.zero & size;
      } else {
        rect = Rect.fromLTRB(0, top, size.width, size.height - barH);
      }
      final view = LyricsView(
        lyrics: app.lyrics,
        version: app.lyricsVersion,
        emptyMessage: app.lyricsMissing,
        time: () => app.player.time + app.settings.lyricOffset,
        kick: () => app.view.kick,
        onSeek: (seconds) => app.player.seek(seconds - app.settings.lyricOffset),
        style: style,
      );
      children.add(Positioned.fromRect(
        rect: rect,
        child: cinema ? view : Container(color: Ui.bg.withValues(alpha: hazy ? 0.5 : 0.7), child: view),
      ));
      final kind = app.lyricsKindLabel;
      if (!cinema && kind.isNotEmpty) {
        children.add(Positioned(
          top: top,
          left: 0,
          child: Glass(padding: EdgeInsets.fromLTRB(Ui.pad, 3, 1.5 * Ui.ch, 6), child: Txt(kind, color: Ui.dim)),
        ));
      }
    }

    // The queue.
    if (app.queueOpen && !mini) {
      children.add(Positioned(
        top: top,
        right: 0,
        bottom: barH,
        width: math.min(52 * Ui.ch, size.width * 0.88),
        child: QueuePanel(app),
      ));
    }

    // The title bar.
    if (!Ui.touch) children.add(Positioned(left: 0, right: 0, top: 0, height: top, child: _TitleBar(app)));

    // Whatever panel is open, over everything but the bar.
    final panel = _panel();
    if (panel != null) {
      children.add(Positioned(
        left: 0,
        right: 0,
        top: full ? 0 : top,
        bottom: full ? 0 : barH,
        child: OverlayArea(onClose: app.closePanels, child: panel),
      ));
    }

    // The bar; in ambient mode and cinema view it slides away until the pointer moves.
    final bar = phone ? _PhoneControls(app, _frame) : Listener(onPointerSignal: (event) => wheelVolume(event, app), child: Bar(app: app, frame: _frame));
    children.add(Positioned(
      left: 0,
      right: 0,
      bottom: 0,
      height: barH,
      child: full
          ? ClipRect(
              child: AnimatedSlide(
                // Touch screens keep the controls up, except in ambient mode, where a tap shows them.
                offset: app.peek || (Ui.touch && !ambient) ? Offset.zero : const Offset(0, 1),
                duration: const Duration(milliseconds: 250),
                child: bar,
              ),
            )
          : bar,
    ));

    // The toast, over everything.
    if (app.toastText.isNotEmpty) {
      children.add(Positioned(
        top: top,
        left: 0,
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: math.max(0, size.width - 14 * Ui.ch)),
          child: Container(
            color: Palette.of(context).accent,
            padding: EdgeInsets.fromLTRB(Ui.pad, 3, 1.5 * Ui.ch, 3),
            child: Txt(app.toastText, color: Ui.bg),
          ),
        ),
      ));
    }

    return Stack(clipBehavior: Clip.hardEdge, children: children);
  }

  /// The upright phone: the cover as a square on top, what is playing under it, the controls at the
  /// bottom within reach of a thumb. Lyrics, the queue and the boxes open over all but the controls.
  Widget _phone(Size size) {
    const pad = 16.0;
    const controlsH = _PhoneControls.height;
    final children = <Widget>[Positioned.fill(child: _Backdrop(app, _frame))];
    final side = math.max(1.0, math.min(size.width - 2 * pad, (size.height - controlsH) * 0.62));
    final art = Rect.fromLTWH((size.width - side) / 2, pad, side, side);

    if (app.lyricsOpen) {
      children.add(Positioned(
        left: 0,
        right: 0,
        top: 0,
        bottom: controlsH,
        child: _artGestures(LyricsView(
          lyrics: app.lyrics,
          version: app.lyricsVersion,
          emptyMessage: app.lyricsMissing,
          time: () => app.player.time + app.settings.lyricOffset,
          kick: () => app.view.kick,
          onSeek: (seconds) => app.player.seek(seconds - app.settings.lyricOffset),
          style: LyricsStyle.cinemaNarrow,
        )),
      ));
    } else {
      children.add(Positioned.fromRect(rect: art, child: _artGestures(_Art(app))));
      children.add(Positioned(
        left: pad,
        right: pad,
        top: art.bottom + 14,
        bottom: controlsH,
        child: app.showEmpty ? _PhoneEmpty(_frame) : _PhoneInfo(app, _frame),
      ));
    }
    if (app.queueOpen) {
      children.add(Positioned(left: 0, right: 0, top: 0, bottom: controlsH, child: QueuePanel(app)));
    }
    children.add(Positioned(left: 0, right: 0, bottom: 0, height: controlsH, child: _PhoneControls(app, _frame)));
    final panel = _panel();
    if (panel != null) children.add(Positioned.fill(child: OverlayArea(onClose: app.closePanels, child: panel)));
    if (app.toastText.isNotEmpty) {
      children.add(Positioned(
        top: 0,
        left: 0,
        right: 0,
        child: Container(
          color: Palette.of(context).accent,
          padding: const EdgeInsets.symmetric(vertical: 6, horizontal: pad),
          child: Txt(app.toastText, color: Ui.bg, ellipsis: false, align: TextAlign.center),
        ),
      ));
    }
    return Stack(clipBehavior: Clip.hardEdge, children: children);
  }

  Widget? _panel() {
    if (app.help.isOpen) return HelpBox(app.help);
    if (app.tour.isOpen) return TourBox(app.tour);
    if (app.about.isOpen) return AboutBox(app.about);
    if (app.onlinePanel.isOpen) return OnlineBox(app.onlinePanel);
    if (app.equalizer.isOpen) return EqualizerBox(app.equalizer);
    if (app.playlists.isOpen) return PlaylistsBox(app.playlists);
    if (app.library.isOpen) return LibraryBox(app.library);
    if (app.settingsMenu.isOpen) return MenuBox(app.settingsMenu);
    if (app.menu.isOpen) return MenuBox(app.menu);
    return null;
  }
}

/// The art, drawn into a repaint boundary so it can be saved and recorded.
class _Art extends StatelessWidget {
  const _Art(this.app);
  final AppController app;

  @override
  Widget build(BuildContext context) {
    final dpr = MediaQuery.devicePixelRatioOf(context);
    return LayoutBuilder(builder: (context, constraints) {
      app.view.resize(constraints.biggest, dpr);
      return RepaintBoundary(
        key: app.artKey,
        child: CustomPaint(painter: AsciiPainter(app.view), size: constraints.biggest, isComplex: true, willChange: true),
      );
    });
  }
}

class _DashedBorder extends StatelessWidget {
  const _DashedBorder();

  @override
  Widget build(BuildContext context) => CustomPaint(painter: _Dashes(Palette.of(context).accent));
}

class _Dashes extends CustomPainter {
  _Dashes(this.color);
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = color
      ..strokeWidth = 1;
    void line(Offset from, Offset to) {
      final length = (to - from).distance;
      final dir = (to - from) / length;
      for (var at = 0.0; at < length; at += 6) {
        canvas.drawLine(from + dir * at, from + dir * math.min(length, at + 3), paint);
      }
    }

    final r = (Offset.zero & size).deflate(0.5);
    line(r.topLeft, r.topRight);
    line(r.topRight, r.bottomRight);
    line(r.bottomRight, r.bottomLeft);
    line(r.bottomLeft, r.topLeft);
  }

  @override
  bool shouldRepaint(_Dashes oldDelegate) => oldDelegate.color != color;
}

/// The queue thumbnail of what is playing, blown up and blurred, over a wash of the accent.
class _Backdrop extends StatelessWidget {
  const _Backdrop(this.app, this.frame);
  final AppController app;
  final Listenable frame;

  @override
  Widget build(BuildContext context) {
    final palette = Palette.of(context);
    final item = app.currentItem;
    final thumb = item == null ? null : app.thumbs[item.path];
    return LayoutBuilder(builder: (context, constraints) {
      final size = constraints.biggest;
      return Stack(fit: StackFit.expand, children: [
        DecoratedBox(
          decoration: BoxDecoration(
            gradient: RadialGradient(
              center: const Alignment(-0.4, -0.2),
              radius: 0.7 * math.sqrt(size.width * size.width + size.height * size.height) / math.min(size.width, size.height).clamp(1, double.infinity),
              colors: [palette.tint, Ui.bg],
            ),
          ),
        ),
        if (thumb != null)
          Positioned(
            left: -size.width * 0.15,
            top: -size.height * 0.15,
            width: size.width * 1.3,
            height: size.height * 1.3,
            child: ImageFiltered(
              imageFilter: ui.ImageFilter.compose(
                outer: ui.ImageFilter.blur(sigmaX: 35, sigmaY: 35, tileMode: TileMode.clamp),
                inner: const ColorFilter.matrix(_saturate16),
              ),
              child: RawImage(image: thumb, fit: BoxFit.cover, filterQuality: FilterQuality.medium),
            ),
          ),
        ListenableBuilder(
          listenable: frame,
          builder: (context, _) => ColoredBox(color: Ui.bg.withValues(alpha: (0.6 - 0.14 * app.view.kick).clamp(0, 1))),
        ),
      ]);
    });
  }
}

const _saturate16 = <double>[
  1.4425, -0.4292, -0.0432, 0, 0, //
  -0.1275, 1.1708, -0.0432, 0, 0, //
  -0.1275, -0.4292, 1.5568, 0, 0, //
  0, 0, 0, 1, 0,
];

/// The title bar: app name, what is playing, the sleep timer, and the window's own buttons.
class _TitleBar extends StatelessWidget {
  const _TitleBar(this.app);
  final AppController app;

  @override
  Widget build(BuildContext context) {
    final palette = Palette.of(context);
    final hidden = app.ambient;
    final clear = app.ambient || app.cinema;
    final showTrack = !app.cinema && !app.mini && !app.showEmpty && !app.trackTitle.startsWith('! ');
    final mac = Platform.isMacOS;
    final ownButtons = isDesktop && !mac;
    final text = hidden
        ? const SizedBox.shrink()
        : Row(children: [
            const Txt('ascii-music', color: Ui.dim, ellipsis: false, height: Ui.titleH),
            if (showTrack) ...[SizedBox(width: 2 * Ui.ch), Flexible(child: Txt(app.trackTitle, height: Ui.titleH))],
            if (app.sleepText.isNotEmpty) ...[SizedBox(width: 2 * Ui.ch), Txt(app.sleepText, color: Ui.dim, ellipsis: false, height: Ui.titleH)],
            if (app.pinned) ...[
              SizedBox(width: 2 * Ui.ch),
              Container(
                color: palette.accent,
                padding: EdgeInsets.symmetric(horizontal: Ui.ch),
                child: const Txt('on top', color: Ui.bg, ellipsis: false),
              ),
            ],
          ]);
    Widget bar = Padding(
      // macOS keeps its traffic lights on the left.
      padding: EdgeInsets.only(left: mac ? 78 : Ui.pad, right: Ui.ch),
      child: text,
    );
    if (isDesktop) bar = DragToMoveArea(child: bar);
    final content = Row(children: [Expanded(child: bar), if (ownButtons) _WindowButtons()]);
    if (clear) return content;
    return Glass(glass: 0.3, child: content);
  }
}

/// Minimise, maximise and close, as text on the grid.
class _WindowButtons extends StatelessWidget {
  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        _WindowButton('─', () => windowManager.minimize()),
        _WindowButton('□', () async {
          if (await windowManager.isMaximized()) {
            await windowManager.unmaximize();
          } else {
            await windowManager.maximize();
          }
        }),
        _WindowButton('✕', () => windowManager.close(), danger: true),
      ]);
}

class _WindowButton extends StatefulWidget {
  const _WindowButton(this.glyph, this.onTap, {this.danger = false});
  final String glyph;
  final VoidCallback onTap;
  final bool danger;

  @override
  State<_WindowButton> createState() => _WindowButtonState();
}

class _WindowButtonState extends State<_WindowButton> {
  bool _hovered = false;

  @override
  Widget build(BuildContext context) => MouseRegion(
        onEnter: (_) => setState(() => _hovered = true),
        onExit: (_) => setState(() => _hovered = false),
        child: GestureDetector(
          onTap: widget.onTap,
          child: Container(
            width: 46,
            height: Ui.titleH,
            alignment: Alignment.center,
            color: _hovered ? (widget.danger ? const Color(0xffc42b1c) : Ui.hover) : null,
            child: Txt(widget.glyph, color: _hovered ? Ui.bright : Ui.dim, ellipsis: false),
          ),
        ),
      );
}

/// Top right: the playback position, or a lit counter while recording.
class _Clock extends StatelessWidget {
  const _Clock(this.app, this.frame);
  final AppController app;
  final Listenable frame;

  @override
  Widget build(BuildContext context) {
    final accent = Palette.of(context).accent;
    return ListenableBuilder(
      listenable: frame,
      builder: (context, _) {
        final recording = app.recorder.active;
        final text = recording
            ? 'rec ${clockTime(app.recorder.elapsed)}'
            : app.currentItem != null
                ? 't ${app.player.time.toStringAsFixed(2).padLeft(5, '0')}s'
                : '';
        if (text.isEmpty || app.mini) return const SizedBox.shrink();
        final padding = EdgeInsets.fromLTRB(1.5 * Ui.ch, 3, Ui.pad, 6);
        final label = Txt(text, color: recording ? Ui.bg : accent, ellipsis: false);
        if (recording) return Container(color: accent, padding: padding, child: label);
        return Glass(padding: padding, child: label);
      },
    );
  }
}

String _thousands(int value) {
  final digits = '$value';
  final out = StringBuffer();
  for (var n = 0; n < digits.length; n++) {
    if (n > 0 && (digits.length - n) % 3 == 0) out.write(',');
    out.write(digits[n]);
  }
  return out.toString();
}

/// Bottom left over the art: what is playing, the current lyric line, and the glyph count.
class _Hud extends StatelessWidget {
  const _Hud(this.app, this.frame, this.width);
  final AppController app;
  final Listenable frame;
  final double width;

  @override
  Widget build(BuildContext context) {
    final ambient = app.ambient;
    final mini = app.mini;
    final info = app.settings.showInfo;
    final shadows = ambient ? const [Shadow(color: Ui.bg, blurRadius: 6), Shadow(color: Ui.bg, blurRadius: 2)] : null;
    Widget line(String text, Color color) => Txt(text, color: color, shadows: shadows);

    final body = ListenableBuilder(
      listenable: frame,
      builder: (context, _) {
        final lyrics = app.lyrics;
        var prev = '';
        var now = '';
        if (lyrics.synced) {
          final at = lineAt(lyrics.lines, (line) => line.time, app.player.time + app.settings.lyricOffset);
          if (at > 0) prev = lyrics.lines[at - 1].text;
          if (at >= 0) now = lyrics.lines[at].text;
        }
        final showLyrics = info && !app.lyricsOpen && (now.isNotEmpty || (prev.isNotEmpty && !mini));
        return Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          if (app.trackTitle.isNotEmpty) line(app.trackTitle, Ui.bright),
          if (info && !mini && app.artistLine.isNotEmpty) line(app.artistLine, Ui.dim),
          if (showLyrics) ...[
            if (!mini) const SizedBox(height: 9),
            if (!mini && prev.isNotEmpty) line(prev, Ui.dim),
            if (now.isNotEmpty) line(now, Ui.bright),
          ],
          if (info && !mini && !ambient && !app.lyricsOpen) ...[
            const SizedBox(height: 9),
            line('letters ${_thousands(app.view.letters)}', Ui.dim),
          ],
        ]);
      },
    );
    final maxWidth = mini ? width : math.min(width * 0.8, 72 * Ui.ch);
    final padding = EdgeInsets.fromLTRB(Ui.pad, mini ? 6 : 9, 2 * Ui.ch, mini ? 6 : 9);
    final box = ConstrainedBox(constraints: BoxConstraints(maxWidth: maxWidth), child: Padding(padding: padding, child: body));
    if (ambient) return box;
    return Glass(child: box);
  }
}

/// The empty screen's prompt.
class _Empty extends StatelessWidget {
  const _Empty(this.frame, this.width);
  final Listenable frame;
  final double width;

  @override
  Widget build(BuildContext context) {
    final accent = Palette.of(context).accent;
    final hints = Ui.touch
        ? [('o', 'open files'), ('d', 'search online'), ('j', 'library'), ('tab', 'menu'), ('?', 'gestures')]
        : [('f', 'open a folder'), ('d', 'search online'), ('j', 'library'), ('tab', 'menu'), ('?', 'shortcuts')];
    return Glass(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: math.min(width * 0.8, 72 * Ui.ch)),
        child: Padding(
          padding: EdgeInsets.fromLTRB(Ui.pad, 9, 2 * Ui.ch, 9),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            ListenableBuilder(
              listenable: frame,
              builder: (context, _) {
                final blink = DateTime.now().millisecondsSinceEpoch % 1000 < 500 || MediaQuery.disableAnimationsOf(context);
                return Text.rich(
                  TextSpan(children: [
                    TextSpan(text: '> ', style: Ui.text(color: accent)),
                    if (Ui.touch)
                      TextSpan(text: 'Pick some music to play', style: Ui.text())
                    else ...[
                      TextSpan(text: 'Drop audio files here, or press ', style: Ui.text()),
                      TextSpan(text: 'o', style: Ui.text(color: Ui.bright)),
                      TextSpan(text: ' to open them', style: Ui.text()),
                    ],
                    TextSpan(text: '_', style: Ui.text(color: blink ? accent : const Color(0x00000000))),
                  ]),
                );
              },
            ),
            const SizedBox(height: 9),
            Wrap(
              spacing: Ui.touch ? Ui.ch : 2 * Ui.ch,
              runSpacing: Ui.touch ? 6 : 0,
              children: [for (final (key, what) in hints) KeyHint(key, what)],
            ),
          ]),
        ),
      ),
    );
  }
}

/// Under the framed cover in cinema view: a progress line, the title and the artist.
class _CineInfo extends StatelessWidget {
  const _CineInfo(this.app, this.frame);
  final AppController app;
  final Listenable frame;

  @override
  Widget build(BuildContext context) {
    return Column(mainAxisSize: MainAxisSize.min, children: [
      ListenableBuilder(
        listenable: frame,
        builder: (context, _) {
          final time = app.player.time;
          final duration = app.player.duration;
          return Row(children: [
            Txt(clockTime(time), color: Ui.bright, ellipsis: false),
            SizedBox(width: 1.5 * Ui.ch),
            Expanded(child: TextProgress(fraction: duration > 0 ? time / duration : 0, onSeek: (at) => app.player.seek(at * duration))),
            SizedBox(width: 1.5 * Ui.ch),
            Txt(clockTime(duration), color: Ui.dim, ellipsis: false),
          ]);
        },
      ),
      const SizedBox(height: 8),
      Txt(app.trackTitle, color: Ui.bright, size: 17, height: 26, align: TextAlign.center),
      Txt(app.artistLine, color: Ui.dim, align: TextAlign.center),
    ]);
  }
}

/// Under the cover on an upright phone: title, artist, and the lyric lines being sung.
class _PhoneInfo extends StatelessWidget {
  const _PhoneInfo(this.app, this.frame);
  final AppController app;
  final Listenable frame;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: frame,
      builder: (context, _) {
        final lyrics = app.lyrics;
        var prev = '';
        var now = '';
        if (lyrics.synced && app.settings.showInfo) {
          final at = lineAt(lyrics.lines, (line) => line.time, app.player.time + app.settings.lyricOffset);
          if (at > 0) prev = lyrics.lines[at - 1].text;
          if (at >= 0) now = lyrics.lines[at].text;
        }
        return Column(mainAxisSize: MainAxisSize.min, children: [
          Txt(app.trackTitle, color: Ui.bright, size: 17, height: 26, align: TextAlign.center),
          if (app.artistLine.isNotEmpty) Txt(app.artistLine, color: Ui.fg, align: TextAlign.center),
          const SizedBox(height: 16),
          if (prev.isNotEmpty) Txt(prev, color: Ui.fg.withValues(alpha: 0.6), align: TextAlign.center),
          if (now.isNotEmpty) ...[
            const SizedBox(height: 4),
            Txt(now, color: Palette.of(context).accent, size: 14, ellipsis: false, align: TextAlign.center),
          ],
        ]);
      },
    );
  }
}

/// Under the wordmark on an upright phone with nothing loaded: where music comes from.
class _PhoneEmpty extends StatelessWidget {
  const _PhoneEmpty(this.frame);
  final Listenable frame;

  @override
  Widget build(BuildContext context) {
    final accent = Palette.of(context).accent;
    return Column(mainAxisSize: MainAxisSize.min, children: [
      ListenableBuilder(
        listenable: frame,
        builder: (context, _) {
          final blink = DateTime.now().millisecondsSinceEpoch % 1000 < 500 || MediaQuery.disableAnimationsOf(context);
          return Text.rich(
            TextSpan(children: [
              TextSpan(text: '> ', style: Ui.text(color: accent)),
              TextSpan(text: 'Pick some music to play', style: Ui.text(color: Ui.bright)),
              TextSpan(text: '_', style: Ui.text(color: blink ? accent : const Color(0x00000000))),
            ]),
          );
        },
      ),
      const SizedBox(height: 14),
      Wrap(
        alignment: WrapAlignment.center,
        spacing: Ui.ch,
        runSpacing: 8,
        children: const [
          KeyHint('j', 'library'),
          KeyHint('o', 'open files'),
          KeyHint('d', 'search online'),
          KeyHint('u', 'playlists'),
        ],
      ),
    ]);
  }
}

/// The upright phone's controls: progress with times, the transport, then the views.
class _PhoneControls extends StatelessWidget {
  const _PhoneControls(this.app, this.frame);
  final AppController app;
  final Listenable frame;

  static const height = 150.0;

  @override
  Widget build(BuildContext context) {
    final accent = Palette.of(context).accent;
    final hazy = Palette.of(context).hazy;
    return Glass(
      border: Border(top: BorderSide(color: hazy ? Ui.fg.withValues(alpha: 0.18) : Ui.rule)),
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 8),
      child: ListenableBuilder(
        listenable: frame,
        builder: (context, _) {
          final player = app.player;
          final time = player.time;
          final duration = player.duration;
          final playing = player.loaded && !player.paused;
          final repeat = app.settings.repeat;
          return Column(children: [
            Row(children: [
              Txt(clockTime(time), color: Ui.bright, ellipsis: false),
              SizedBox(width: 1.5 * Ui.ch),
              Expanded(child: TextProgress(fraction: duration > 0 ? time / duration : 0, onSeek: (at) => player.seek(at * duration))),
              SizedBox(width: 1.5 * Ui.ch),
              Txt(clockTime(duration), color: Ui.dim, ellipsis: false),
            ]),
            const SizedBox(height: 4),
            SizedBox(
              height: 56,
              child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
                BarButton(label: 'shuf', on: app.settings.shuffle, narrow: true, onTap: app.toggleShuffle),
                BarButton(label: '<<', sym: true, onTap: app.previous),
                _PlayButton(playing: playing, accent: accent, onTap: app.togglePlay),
                BarButton(label: '>>', sym: true, onTap: app.next),
                BarButton(label: repeat == 'off' ? 'rep' : 'rep ${repeat == 'one' ? '1' : 'all'}', on: repeat != 'off', narrow: true, onTap: app.cycleRepeat),
              ]),
            ),
            const Spacer(),
            Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              BarButton(label: 'lyrics', on: app.lyricsOpen, narrow: true, onTap: app.toggleLyrics),
              BarButton(label: 'cinema', on: app.cinema, narrow: true, onTap: app.toggleCinema),
              BarButton(label: 'ambient', on: app.ambient, narrow: true, onTap: app.toggleAmbient),
              BarButton(label: 'queue', on: app.queueOpen, narrow: true, onTap: app.toggleQueue),
              BarButton(label: 'menu', narrow: true, onTap: () => app.menu.isOpen ? app.closePanels() : app.show(app.menu.open)),
            ]),
          ]);
        },
      ),
    );
  }
}

/// The big play button: what a press does, as phones show it.
class _PlayButton extends StatefulWidget {
  const _PlayButton({required this.playing, required this.accent, required this.onTap});
  final bool playing;
  final Color accent;
  final VoidCallback onTap;

  @override
  State<_PlayButton> createState() => _PlayButtonState();
}

class _PlayButtonState extends State<_PlayButton> {
  bool _pressed = false;

  @override
  Widget build(BuildContext context) => GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: (_) => setState(() => _pressed = true),
        onTapUp: (_) => setState(() => _pressed = false),
        onTapCancel: () => setState(() => _pressed = false),
        onTap: widget.onTap,
        child: Container(
          width: 64,
          height: 48,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: _pressed ? widget.accent : widget.accent.withValues(alpha: 0.14),
            border: Border.all(color: widget.accent),
          ),
          child: Txt(widget.playing ? '||' : '>', color: _pressed ? Ui.bg : widget.accent, size: 20, height: 28, ellipsis: false),
        ),
      );
}
