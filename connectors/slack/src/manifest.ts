// What a company pastes in Slack to make its own internal app. It only asks for rights to read.
export const manifest = (url: string) => ({
  display_information: {
    name: 'Mineness',
    description: 'Turns what is said in linked channels into knowledge with sources. Only reads.',
    background_color: '#000000',
  },
  features: {
    bot_user: {
      display_name: 'Mineness',
      always_online: true,
    },
  },
  oauth_config: {
    scopes: {
      bot: [
        'channels:read',
        'groups:read',
        'channels:history',
        'groups:history',
        'users:read',
        'users:read.email',
      ],
    },
  },
  settings: {
    event_subscriptions: {
      request_url: `${url}/hooks/slack`,
      bot_events: [
        'message.channels',
        'message.groups',
        'member_joined_channel',
        'member_left_channel',
        'channel_archive',
        'channel_created',
        'channel_deleted',
        'channel_left',
        'channel_rename',
        'channel_unarchive',
        'group_archive',
        'group_deleted',
        'group_left',
        'group_rename',
        'team_join',
        'user_change',
      ],
    },
    org_deploy_enabled: false,
    socket_mode_enabled: false,
    token_rotation_enabled: false,
  },
});
