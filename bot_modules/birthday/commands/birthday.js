const { SlashCommandBuilder, EmbedBuilder } = require('discord.js');
const oracledb = require('oracledb');
const { log, oracle , api} = require('../../../utils');


module.exports = {
	data: new SlashCommandBuilder()
		.setName('birthday')
		.setDescription('all birthday related commands')
        .addSubcommand(subcommand =>
            subcommand
                .setName('set')
                .setDescription('set the channel for birthday notifications'))
        .addSubcommand(subcommand =>
            subcommand
                .setName('register')
                .setDescription('registers your birthdate to the bot')
                .addNumberOption(option => 
                    option
                        .setName('month')
                        .setDescription('integer, the month')
                        .setRequired(true))
                .addNumberOption(option => 
                    option
                        .setName('day')
                        .setDescription('integer, the day')
                        .setRequired(true)))
            .addSubcommand(subcommand =>
                subcommand
                    .setName('next')
                    .setDescription('tells you the next upcoming birthday')),
	async execute(interaction) {
        switch(interaction.options.getSubcommand()){
            case 'set':
                await birthdaySet(interaction);
                break;
            case 'register':
                await birthdayRegister(interaction);
                break;
            case 'next':
                await birthdayNext(interaction);
                break;
            default:
                interaction.reply({content:'What subcommand did you even try?', ephemeral: true});
        }
	},
};

/**
 * Sets the channel to post the birthday notification to
 * @param {*} interaction 
 * @returns 
 */
async function birthdaySet(interaction){
    log.logDebug(interaction.client, 'Updating Birthday notification channel on database');
    let connection = await oracledb.getConnection(interaction.client.dbLogin);
    try{
        // check if user is admin
        let result = await connection.execute(
            `SELECT admin
            FROM discord_accounts
            WHERE discord_id=:0`,
            [interaction.member.id],
            {}
        );

        // only allow admins to perform command
        if(result.rows.length > 0){
            if(result.rows[0][0] == true){

                // insert guild info if doesnt exist
                await connection.execute(
                    `INSERT INTO guilds (guild_id)
                    SELECT :guild_id
                    FROM dual
                    WHERE NOT EXISTS(
                        SELECT * FROM guilds
                        WHERE (guild_id = :guild_id)
                    )`,
                    {guild_id: interaction.guild.id},
                    {}
                );
            
                // upsert notification channel
                await connection.execute(
                    `MERGE INTO notification_channels USING dual ON (guild_id=:guild_id AND notification_type='birthday')
                    WHEN MATCHED THEN UPDATE SET channel_id=:channel_id
                    WHEN NOT MATCHED THEN INSERT
                    VALUES(:guild_id, 'birthday', :channel_id)`,
                {guild_id: interaction.guild.id,
                channel_id: interaction.channel.id},
                {autoCommit:true});
                return interaction.reply({content: 'Channel successfully set!', ephemeral: true});
            }
        }
        interaction.reply({content: 'You are no admin!', ephemeral: true});
    }
    catch(error){
        log.logDebug(interaction.client, error);
    }
    finally{
        if(connection)
            connection.close();
    }
}

/**
 * Sets the birthday month and day in the database
 * @param {*} interaction 
 * @returns 
 */
async function birthdayRegister(interaction){
    log.logDebug(interaction.client, 'Updating Discord Birthday on database');
    let month = interaction.options.getNumber('month') - 1;
    let day = interaction.options.getNumber('day');
    if(month >= 0 && month <= 11){
        if(day >= 1 && day <= 31){
            await oracle.oracleQuery(
                `MERGE INTO discord_accounts USING dual ON (discord_id=:discord_id)
                WHEN MATCHED THEN UPDATE SET birth_month=:month, birth_day=:day
                WHEN NOT MATCHED THEN INSERT
                VALUES(:discord_id, 0, :month, :day)`,
                {discord_id: interaction.member.id,
                month: month,
                day: day},
                {autoCommit:true},
                client);
                log.logDebug(interaction.client, "Birthday registered and updated to database");
                return interaction.reply({content:'Birthday Registered!', ephemeral:true});
        }
    }

    interaction.reply({content:'You did not put a real date', content: ephemeral});
    log.logDebug(interaction.client, "Failure to input birthday date");
}

/**
 * Replies to the user with a full list of upcoming birthdays as an embed
 * @param {} interaction 
 */
async function birthdayNext(interaction){
    const client = interaction.client;

    const today = new Date();
    today.setTime(today.getTime() - (8*60*60*1000))
    let year = today.getFullYear();

    // make api call to my personal api for access to db
    let discordBirthdays;
    try {
        discordBirthdays = (await api.get('/discord/birthdays')).data;
    } catch (error) {
        log.logDebug(interaction.client, error);
    }

    if(discordBirthdays){
        // for this guild, filter to only guild member birthdays
        const guildMembers = await interaction.guild.members.fetch();
        const guildBirthdays = Object.fromEntries(
            Object.entries(discordBirthdays).filter(([discordId]) => guildMembers.has(discordId))
        );

        // API are 1-indexed months, date is 0-indexed. normalize to 0-index
        const sortedBirthdays = Object.entries(guildBirthdays)
            .filter(([, birthday]) => birthday.month != null && birthday.date != null)
            .map(([discordId, birthday]) => ({
                discordId,
                month: birthday.month - 1,
                date: birthday.date,
            }))
            .sort((a, b) => (a.month - b.month) || (a.date - b.date)); // sort by month, date

        // resolve each birthday to its actual next occurrence (this year, or next year if already passed)
        const upcomingBirthdays = sortedBirthdays
            .map(birthday => {
                let birthdate = new Date(year, birthday.month, birthday.date);
                if(birthdate < today){
                    birthdate = new Date(year + 1, birthday.month, birthday.date);
                }
                return { ...birthday, birthdate };
            })
            .sort((a, b) => a.birthdate - b.birthdate);

        if(upcomingBirthdays.length > 0){
            // Discord embed descriptions are capped at 4096 characters; cut off and note how many didn't fit
            const DESCRIPTION_LIMIT = 4000;
            const lines = [];
            let cutOffCount = 0;
            for(let i = 0; i < upcomingBirthdays.length; i++){
                const birthday = upcomingBirthdays[i];
                const dayDifference = Math.floor((birthday.birthdate - today) / (1000 * 60 * 60 * 24));
                const dateLabel = birthday.birthdate.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
                const line = `• <@${birthday.discordId}> — ${dateLabel} (in ${dayDifference} day${dayDifference === 1 ? '' : 's'})`;

                if(lines.join('\n').length + line.length + 1 > DESCRIPTION_LIMIT){
                    cutOffCount = upcomingBirthdays.length - i;
                    break;
                }
                lines.push(line);
            }

            const embed = new EmbedBuilder()
                .setTitle('🎂 Next Birthdays')
                .setDescription(lines.join('\n'))
                .setColor(0xF5A623);

            if(cutOffCount > 0){
                embed.setFooter({ text: `+${cutOffCount} more not shown` });
            }

            interaction.reply({ embeds: [embed], ephemeral: true });
        }
        else {
            log.logDebug(client, 'No upcoming birthdays.');
            interaction.reply({ content: 'No upcoming birthdays.', ephemeral: true });
        }
    }
    else {
        log.logDebug(client, 'Birthday next had no results');
        interaction.reply({ content: 'No birthday data available.', ephemeral: true });
    }
}