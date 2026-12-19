/** HTTP layer for the authenticated user's profile. */
export function createUserController({ userService }) {
  return {
    /** GET /api/users/me */
    async getMe(req, res) {
      const user = await userService.getProfile(req.user.id);
      res.json({ user });
    },

    /** PUT /api/users/me - currently supports updating the display name. */
    async updateMe(req, res) {
      const user = await userService.updateProfile(req.user.id, req.validated.body);
      res.json({ user });
    },
  };
}
