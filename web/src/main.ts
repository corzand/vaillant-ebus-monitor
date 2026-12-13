/** The dashboard: a Svelte app (App.svelte) with one view per section, served as app.js and app.css. */
import 'uplot/dist/uPlot.min.css';
import './style.css';
import { mount } from 'svelte';
import App from './App.svelte';

mount(App, { target: document.getElementById('app')! });
