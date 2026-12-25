import { useMemo, type ReactNode } from 'react';
import { ThemeProvider as MuiThemeProvider, createTheme } from '@mui/material/styles';
import type {} from '@mui/x-data-grid/themeAugmentation';
import { useTheme } from '../../context/ThemeContext';

export function MuiThemeBridge({ children }: { children: ReactNode }) {
  const { theme: mode } = useTheme();
  const muiTheme = useMemo(() => createTheme({
    palette: {
      mode,
      primary: { main: 'rgb(var(--primary))' },
      success: { main: 'rgb(var(--success))' },
      warning: { main: 'rgb(var(--warning))' },
      error: { main: 'rgb(var(--danger))' },
      info: { main: 'rgb(var(--info))' },
      background: { default: 'rgb(var(--bg))', paper: 'rgb(var(--surface))' },
      text: { primary: 'rgb(var(--text))', secondary: 'rgb(var(--muted))' },
      divider: 'rgb(var(--border))',
    },
    typography: { fontFamily: '"Geist Variable", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', fontSize: 14, button: { textTransform: 'none', fontWeight: 600 } },
    shape: { borderRadius: 8 },
    components: {
      MuiDataGrid: {
        styleOverrides: {
          root: {
            borderColor: 'rgb(var(--border))',
            color: 'rgb(var(--text))',
            backgroundColor: 'rgb(var(--surface))',
            fontSize: 13,
            fontFamily: 'inherit',
            '& .MuiDataGrid-columnHeaders': { backgroundColor: 'rgb(var(--surface))', borderColor: 'rgb(var(--border))' },
            '& .MuiDataGrid-columnHeaderTitle': { fontWeight: 600, fontSize: 13 },
            '& .MuiDataGrid-cell': { borderColor: 'rgb(var(--border) / 0.7)', fontSize: 13 },
            '& .MuiDataGrid-footerContainer': { borderColor: 'rgb(var(--border))' },
            '& .MuiDataGrid-row:hover': { backgroundColor: 'rgb(var(--accent))' },
            '& .MuiDataGrid-row.selected-trade-row': { backgroundColor: 'rgb(var(--primary) / 0.09)' },
            '& .MuiDataGrid-row.selected-trade-row:hover': { backgroundColor: 'rgb(var(--primary) / 0.14)' },
            '& .MuiDataGrid-cell:focus, & .MuiDataGrid-columnHeader:focus': { outline: '2px solid rgb(var(--focus))', outlineOffset: -2 },
          },
        },
      },
    },
  }), [mode]);

  return <MuiThemeProvider theme={muiTheme}>{children}</MuiThemeProvider>;
}
