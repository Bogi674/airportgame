import { render } from 'preact';
import { App } from './App';
import './theme.css';
import { initTheme } from './theme';
import { initUiScale } from './uiScale';
import { KitPage } from './kit/KitPage';
import { FixturesPage } from './kit/FixturesPage';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app root');
initTheme();
initUiScale();
// `?kit` opens the primitives test page of UI revision 6 (task R6-02) and `?fixtures` the terminal kit bake page (BUG2)
// instead of the game.
const params = new URLSearchParams(location.search);
render(params.has('kit') ? <KitPage /> : params.has('fixtures') ? <FixturesPage /> : <App />, root);
