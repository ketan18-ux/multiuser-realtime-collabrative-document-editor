export function createUserController({ userService }) {
  return {
    async getMe(req, res) {
      const user = await userService.getProfile(req.user.id);
      res.json({ user });
    },

    async updateMe(req, res) {
      const user = await userService.updateProfile(req.user.id, req.validated.body);
      res.json({ user });
    },
  };
}
