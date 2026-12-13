/** The dashboard: a Svelte app (App.svelte) with one view per section, served as app.js and app.css. */
import 'uplot/dist/uPlot.min.css';
import './style.css';
import { mount } from 'svelte';
import App from './App.svelte';

const target = document.getElementById('app')!;
// The "Caricamento…" of index.html goes; from now on errors are the app's own to show.
target.replaceChildren();
target.dataset['started'] = 'true';
mount(App, { target });
