import { Component, type ReactNode } from 'react';

/** Extras stay extras: if what is inside breaks or doesn't load, it goes away and the rest carries on. */
export default class Quiet extends Component<{ onFail?: () => void; children: ReactNode }> {
  componentDidCatch() { this.props.onFail?.(); }
  static getDerivedStateFromError() { return { failed: true }; }
  state = { failed: false };
  render() { return this.state.failed ? null : this.props.children; }
}
