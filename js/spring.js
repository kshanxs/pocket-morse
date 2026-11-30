/** Damped-spring physics helper (Disney-style settle with overshoot). */
export class Spring {
  constructor(value = 0, stiffness = 280, damping = 18) {
    this.val = value;
    this.target = value;
    this.vel = 0;
    this.stiffness = stiffness;
    this.damping = damping;
  }

  impulse(dv) {
    this.vel += dv;
  }

  step(dt) {
    const force = (this.target - this.val) * this.stiffness;
    this.vel += force * dt;
    this.vel *= Math.exp(-this.damping * dt);
    this.val += this.vel * dt;
    return this.val;
  }
}
