import { renderToString } from 'react-dom/server';
import { Tour } from './demo';

export const overview = renderToString(<Tour />);
