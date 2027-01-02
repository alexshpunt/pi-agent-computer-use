export const HELP = `desktop-axi controls windows of programs on Windows. For web pages, use agent-browser.

  desktop-axi                               List the open windows
  desktop-axi open <program|path|address> [-- ARGS]   Start a program and print its window
  desktop-axi snapshot <window>             Print the elements with references, such as [ref=e5]
      --interactive (-i)  only elements that you can use      --find TEXT  only matches
      --all               also what is scrolled out of view   --limit N    more rows
  desktop-axi text @e5                      Print the complete text of an element
  desktop-axi screenshot <window> FILE.png  Write a picture. Then open the file to see it
      --region X,Y,W,H    only this part, in pixels of the whole picture, with all its details
      --full              every pixel, to read small text. Points do not refer to this picture

Act on an element (@e5), or on a point of the last screenshot (WINDOW 120,80):
  click <@ref | window x,y>                 --double  --right  --middle  --hold Control
  fill @ref TEXT                            Replace the text of a field
  type <@ref | window> TEXT                 Type at the cursor
  press <@ref | window> KEYS                Such as Enter, Control+s, Alt+F4
  select @ref [OPTION]                      Select an item, or an option of a list
  check @ref    uncheck @ref
  scroll <@ref | window [x,y]> <up|down|left|right> [N]
  drag <window> x,y x,y [x,y ...]
  pen <window> x,y,PRESSURE x,y,PRESSURE ...   Draw a line with a pen. PRESSURE is 0 to 1, and it changes evenly
                                            between two points. The word lift starts the next line
      --eraser  --right (the button of the pen)   Tilt in degrees: x,y,PRESSURE,TILTX,TILTY
  play <window> STEP ...                    Keys and mouse at exact times, such as in a game:
      play w3 hold:w wait:500 Space by:300,0:400 mouse-left:200 release:w
      KEY or KEY:MS   press it, or hold it so long    hold:KEY  release:KEY  wait:MS   in milliseconds
      to:x,y          put the mouse on a point        by:dx,dy or by:dx,dy:MS   move it from where it is
      wheel:N         down, or up with -N             mouse-left  mouse-right  mouse-middle   are keys too
  hover <@ref | window x,y>
  menu <window> "File > Save as"            Menu bar of the window

Windows:
  focus, minimize, maximize, restore, close <window>
  move <window> x,y    resize <window> 1200x800
  wait <window>                             Until the window is there
      --text TEXT   --gone TEXT   --closed   --timeout SECONDS (10)
  record <window> FILE.mp4 --seconds N      A film, also with --region. Run it in the background to act
                                            at the same time

Programs without a window, which have only an icon at the clock:
  tray <name>                               Press the icon, also a hidden one   --right  open its menu

The whole computer:
  screenshot screen FILE.png    record screen FILE.mp4 --seconds N    The main screen, only to look at it
  record sound FILE.wav --seconds N         What the computer plays

A window is its short name (w3), its program (notepad) or a part of its title.
An action works in the background if the program permits it. If an action had no effect, add --real:
it uses the real mouse and keyboard, which the person at the computer sees. pen and play always use them.
A window belongs to you after your first action in it. It is free again after 5 minutes without one.

Options for each command:
  --machine HOST    the desktop of another computer, by its SSH name
  --json            data for scripts
`;
