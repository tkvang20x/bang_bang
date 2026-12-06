/* Game360MainFrame: stretch the sea backdrop, center the 1000x600 middle
 * canvas, and anchor the 760x46 MenuButtonFrame right=-2/bottom=4.
 * The backdrop always fills the window; the UI itself follows uiScale().
 */
export const FLASH_WORLD_MIN = Object.freeze({width:1000,height:600});
export const FLASH_MENU = Object.freeze({width:760,height:46,right:-2,bottom:4});

/* Share of the window the native UI may grow into on large screens. Below 1
 * leaves breathing room so a 1000x600 Flash layout does not look oversized
 * on a desktop window at 100% browser zoom. */
export const UI_FILL_RATIO = 0.8;

/** Uniform UI scale for a window whose exact-fit scale is `fit`.
 * Windows smaller than the native size shrink to fit exactly; larger windows
 * magnify to UI_FILL_RATIO of the fit, never below native (1). */
export function uiScale(fit) {
  fit=Number(fit);
  if(!(fit>0))return 1;
  return fit<=1?fit:Math.max(1,fit*UI_FILL_RATIO);
}

export function flashOutsideLayout(width,height,panel=FLASH_WORLD_MIN) {
  width=Math.max(1,Number(width)||1);height=Math.max(1,Number(height)||1);
  const panelWidth=Math.max(1,Number(panel.width)||1000),panelHeight=Math.max(1,Number(panel.height)||600);
  const scale=uiScale(Math.min(width/Math.max(1000,panelWidth),height/Math.max(600,panelHeight)));
  const worldWidth=width/scale,worldHeight=height/scale;
  return {scale,width:worldWidth,height:worldHeight,
    panel:{x:(worldWidth-panelWidth)/2,y:(worldHeight-panelHeight)/2,width:panelWidth,height:panelHeight},
    middle:{x:(worldWidth-1000)/2,y:(worldHeight-600)/2,width:1000,height:600},
    menu:{x:worldWidth-FLASH_MENU.width-FLASH_MENU.right,y:worldHeight-FLASH_MENU.height-FLASH_MENU.bottom,
      width:FLASH_MENU.width,height:FLASH_MENU.height}};
}

// The chapter map is a navigable outside screen with the native bottom dock,
// not a blocking dialog. Equipment/companion windows can be opened above it.
export const outsideModalScreen=screen=>['garage','crystals','inventory','shop','profile','military','leaderboard','guild','companions','mailbox','worldboss'].includes(screen);
